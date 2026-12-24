/**
 * The loo write pipeline: POST /loos, PUT /loos/:id and the report, restore and
 * verify actions. Each function decides whether the write goes straight to the
 * map, is queued for moderation or is refused for want of an account
 * (decideWrite), applies the write guards, the daily cap and the queued-write
 * limit, and returns what happened. The routes
 * (src/routes/loos/index.ts) turn that into a response. docs/write-safety.md is
 * the specification.
 */
import type { QueuedChangeResponse, WriteAccessResponse } from "@toiletmap/api-contract";
import type { z } from "zod";
import { extractContributor } from "../../auth/contributor";
import type { Prisma } from "../../prisma";
import type {
  createMutationSchema,
  reportSchema,
  restoreSchema,
  updateMutationSchema,
} from "../../routes/loos/schemas";
import type { Env, RequestUser, UnverifiedCredentials } from "../../types";
import type { ContributorRefusal } from "../contributor-access";
import { generateLooId } from "../loo";
import { isEmptyMutation, isStaleBase } from "../loo/diff";
import {
  type LooService,
  type StateChangeResult,
  stripAreaId,
  type VerifyResult,
} from "../loo/loo.service";
import type { WriteActor } from "../loo/persistence";
import type { LooResponse } from "../loo/types";
import { REPEAT_CREATE_WINDOW_MINUTES } from "../loo/writes";
import type { PendingPayloads } from "../pending-change/payloads";
import type {
  PendingChangeService,
  PendingChangeType,
} from "../pending-change/pending-change.service";
import type { WriteMode } from "../write-mode";
import { writeUnderDailyCap } from "./daily-cap";
import { planUpdate, updateFromBase } from "./update-steps";
import {
  checkNonAdminFields,
  checkNonAdminLocation,
  idNotAllowedRefusal,
  isLargeMove,
  isMove,
  type WriteRefusal,
} from "./write-guards";

type CreateBody = z.infer<typeof createMutationSchema>;
type UpdateBody = z.infer<typeof updateMutationSchema>;
type ReportBody = z.infer<typeof reportSchema>;
type RestoreBody = z.infer<typeof restoreSchema>;

/**
 * One write as the pipeline sees it: the caller, the services, and the checks
 * that need the request, which the route binds to it. The pipeline calls each
 * check at its own point, so their order is the pipeline's.
 *
 * Its trust decisions (`canWriteDirectly`, `isConfirmedAdmin` and the
 * queued-write limiter) are bound to the request by `writeRequest(c)`
 * in src/routes/loos/index.ts, the only place that should build one.
 */
export type WriteRequest = {
  user: RequestUser | null | undefined;
  /** The write kill switch's mode (writeModeGate). */
  writeMode: WriteMode | undefined;
  /** Why credentials the request sent did not count (`user` is then empty). */
  unverifiedCredentials: UnverifiedCredentials | undefined;
  env: Pick<Env, "AUTH0_PROFILE_KEY" | "ACCOUNT_DAILY_CAP">;
  /** The caller's IP, stored on a queued change only. */
  ip: string | null;
  looService: LooService;
  pendingChangeService: PendingChangeService;
  /** `canWriteDirectly` (auth/access.ts) for the caller. */
  canWriteDirectly: () => Promise<boolean>;
  /** `isConfirmedAdmin` (auth/access.ts) for the caller. Each call asks again. */
  isConfirmedAdmin: () => Promise<boolean>;
  /** Spends one queued write from the caller's limit: true when they are over it. */
  queuedWriteLimited: () => Promise<boolean>;
  /** Schedules the Slack alerts (services/moderation-alert.ts). */
  alerts: {
    queued: () => void;
    dailyCap: (details: { sub: string; looId: string; cap: number }) => void;
    removal: (looId: string) => void;
    accountChange: (details: { sub: string; looId: string }) => void;
  };
};

/**
 * Why a write that the caller could otherwise have applied was queued (the
 * 202 body's `reason`):
 * - `large_move`: a non-admin moved a toilet more than 50 m;
 * - `daily_cap`: the account reached its daily cap of removals, restores and moves
 *   (daily-cap.ts);
 * - `queue_mode`: the write kill switch is in queue mode (services/write-mode.ts).
 * Writes queued because the caller is blocked, or their block status is unknown, carry no
 * reason.
 */
export type QueueReason = NonNullable<QueuedChangeResponse["reason"]>;

/** Queued for moderation: 202. */
type Queued = { status: "queued"; id: string; reason?: QueueReason };

/** Over the queued-write limit: 429, nothing queued. */
type RateLimited = { status: "rate_limited" };

/** Refused by a write guard (see write-guards.ts): 400. */
type Refused = { status: "refused"; refusal: WriteRefusal };

/** The toilet changed since the caller's version: 409 with it as it is now. */
type Conflict = { status: "conflict"; current: LooResponse };

/** Not signed in: 401 (or 503), nothing queued. */
type SignInRefused = { status: "sign_in"; refusal: ContributorRefusal };

export type CreateResult =
  | SignInRefused
  | Refused
  | RateLimited
  | Queued
  | { status: "created"; loo: LooResponse };

export type UpdateResult =
  | SignInRefused
  | Refused
  | RateLimited
  | Queued
  | Conflict
  | { status: "not_found" }
  /** A queued edit that would change nothing: nothing is queued. */
  | { status: "unchanged" }
  /** Written, or already as asked. */
  | { status: "saved"; loo: LooResponse };

export type ReportResult = SignInRefused | RateLimited | Queued | StateChangeResult;

export type RestoreResult =
  | SignInRefused
  | RateLimited
  | Queued
  | StateChangeResult
  /** Restored, but the moderator note it carried was not kept. */
  | { status: "details_ignored"; loo: LooResponse };

/** Bounded retries when a concurrent write lands between our read and our update. */
const MAX_UPDATE_ATTEMPTS = 3;

/**
 * Who a write is attributed to: the caller's contributor name and Auth0 sub
 * (stored privately in `toilets.updated_by_sub`, or on a queued change). Both
 * are null only when `user` is: `WriteRequest.user` is optional because verify
 * takes callers who are not signed in, but verify does not call this, and every
 * caller of this runs after `decideWrite`, which refuses a write with no user.
 */
const writeActor = (
  user: RequestUser | null | undefined,
  env: WriteRequest["env"],
): WriteActor => ({
  contributor: user ? extractContributor(user, env.AUTH0_PROFILE_KEY) : null,
  sub: user?.sub ?? null,
});

/**
 * After a write that went straight to the map: tells the alerts whose it was, so an account that
 * changes a lot of toilets is noticed. Confirmed admins are left out, as they are of the daily cap.
 */
const directChange = (req: WriteRequest, admin: boolean, looId: string): void => {
  if (!admin && req.user) req.alerts.accountChange({ sub: req.user.sub, looId });
};

const refused = (refusal: WriteRefusal): Refused => ({ status: "refused", refusal });

/** The inputs of {@link contributorRefusal}: the caller's credentials. */
type ContributorInputs = Pick<WriteRequest, "user" | "unverifiedCredentials">;

/**
 * The first step of {@link decideWrite}: whether this caller may suggest a change at all.
 * Adding, editing, reporting and restoring need an account, so a caller who is not signed in
 * is refused, and the refusal says why there is no user: no credentials
 * (`sign_in_required`), a cookie session that ended (`session_expired`), or credentials that
 * could not be checked because Auth0's signing keys are unavailable (`sign_in_unavailable`).
 *
 * It reads nothing but the request, so the add, edit, report and restore routes run it
 * before reading the body (`refuseWithoutAccount` in src/middleware/contributor-access.ts);
 * decideWrite runs it again, so the pipeline and write-access answer the same.
 */
export const contributorRefusal = (req: ContributorInputs): ContributorRefusal | null => {
  if (req.user) return null;
  if (req.unverifiedCredentials === "keys_unavailable") return "sign_in_unavailable";
  if (req.unverifiedCredentials === "session_ended") return "session_expired";
  return "sign_in_required";
};

/** What {@link decideWrite} decides: applied, queued (with a reason, or none), or refused. */
export type WriteDecision =
  | { direct: true }
  | { direct: false; reason?: "queue_mode" }
  | { direct: false; refused: ContributorRefusal };

/**
 * Whether a write goes straight to the map, is queued, or is refused:
 * 1. a caller who is not signed in is refused ({@link contributorRefusal}), whatever the
 *    write mode;
 * 2. in queue mode only confirmed admins (`admin`) write directly, and the trust rule is not
 *    asked;
 * 3. otherwise the trust rule decides (canWriteDirectly).
 * Read-only mode never gets here: writeModeGate answers 503 first. Verify reads a refusal as
 * "not direct" (verifyLoo). Exported for its unit test (loo-write.test.ts).
 */
export const decideWrite = async (
  req: Pick<WriteRequest, "writeMode" | "canWriteDirectly"> & ContributorInputs,
  admin: boolean,
): Promise<WriteDecision> => {
  const refusal = contributorRefusal(req);
  if (refusal) return { direct: false, refused: refusal };
  if (req.writeMode === "queue") {
    return admin ? { direct: true } : { direct: false, reason: "queue_mode" };
  }
  return (await req.canWriteDirectly()) ? { direct: true } : { direct: false };
};

/** A {@link WriteDecision} that refused the caller, as a pipeline result. */
const signInRefused = (decision: WriteDecision): SignInRefused | null =>
  "refused" in decision ? { status: "sign_in", refusal: decision.refused } : null;

/** A {@link WriteDecision}'s queue reason, when it has one. */
const queueReason = (decision: WriteDecision): "queue_mode" | undefined =>
  !decision.direct && "reason" in decision ? decision.reason : undefined;

/**
 * GET /loos/write-access: what {@link decideWrite} decides for this caller now,
 * asked as a write asks it (`isConfirmedAdmin`, then `decideWrite`), so the
 * site's promise before a save cannot drift from the write. The daily cap,
 * which depends on what the account has already done, is left out. In
 * read-only mode every write is refused, so that is the answer. A refusal for
 * want of an account is `sign_in_required` (no credentials, or a session that
 * ended), or `sign_in_unavailable` when Auth0's signing keys could not be
 * fetched to check the credentials sent.
 */
export const writeAccess = async (
  req: Pick<WriteRequest, "writeMode" | "canWriteDirectly" | "isConfirmedAdmin"> &
    ContributorInputs,
): Promise<WriteAccessResponse> => {
  if (req.writeMode === "read-only") {
    return { direct: false, reason: "read_only", largeMovesDirect: false };
  }
  const admin = await req.isConfirmedAdmin();
  const decision = await decideWrite(req, admin);
  if ("refused" in decision) {
    const reason =
      decision.refused === "sign_in_unavailable" ? "sign_in_unavailable" : "sign_in_required";
    return { direct: false, reason, largeMovesDirect: false };
  }
  // The same fact updateLoo reads to queue a big move
  // (`if (!admin && isLargeMove(...))`), so the promise and the write agree.
  return { ...decision, largeMovesDirect: decision.direct && admin };
};

/**
 * Queues a change for moderation and alerts moderators (when configured),
 * unless the caller is over the queued-write limit: the limit is spent only on
 * a change that is actually queued, so a refused one can be fixed and resent.
 * The submitter is recorded (name and Auth0 sub) so approval credits them.
 * `reason` explains a queued write from a caller who could otherwise have
 * written directly; a `daily_cap` one also posts the daily-cap alert, with the
 * cap the account reached (`dailyCap`).
 */
const queueForModeration = async <T extends PendingChangeType>(
  req: WriteRequest,
  type: T,
  payload: PendingPayloads[T],
  looId: string | null,
  baseUpdatedAt: string | Date | null | undefined,
  reason?: QueueReason,
  dailyCap?: number,
): Promise<RateLimited | Queued> => {
  if (await req.queuedWriteLimited()) return { status: "rate_limited" };

  const { user } = req;
  const submitter = writeActor(user, req.env);
  const { id } = await req.pendingChangeService.queue(type, payload, {
    looId,
    ip: req.ip,
    baseUpdatedAt: baseUpdatedAt ? new Date(baseUpdatedAt) : null,
    submittedBy: submitter.contributor,
    submitterSub: submitter.sub,
  });
  req.alerts.queued();
  if (reason === "daily_cap" && dailyCap !== undefined && user && looId) {
    req.alerts.dailyCap({ sub: user.sub, looId, cap: dailyCap });
  }
  return { status: "queued", id, reason };
};

/** POST /loos */
export const createLoo = async (req: WriteRequest, body: CreateBody): Promise<CreateResult> => {
  const { user, looService } = req;
  const { id: sentId, ...rest } = body;

  // Ids are generated, whoever creates: a body that names one is refused
  // rather than given a different id.
  if (sentId !== undefined) return refused(idNotAllowedRefusal());

  // Only confirmed admins set the admin-only fields; the write guards apply
  // whether the create is written or queued.
  const admin = await req.isConfirmedAdmin();
  if (!admin) {
    const refusal = checkNonAdminFields(rest) ?? checkNonAdminLocation(rest.location);
    if (refusal) return refused(refusal);
  }

  const decision = await decideWrite(req, admin);
  const refusal = signInRefused(decision);
  if (refusal) return refusal;
  if (!decision.direct) {
    // Blocked, block status unknown, or queue mode: queue for approval.
    // Approval generates the id. The same create queued moments ago by the
    // same account (a save repeated after a lost answer) is answered with that
    // change, before the queued-write limit is spent.
    const reason = queueReason(decision);
    const repeat = await req.pendingChangeService.findPendingCreate(
      rest,
      user?.sub ?? null,
      REPEAT_CREATE_WINDOW_MINUTES,
    );
    if (repeat) return { status: "queued", id: repeat.id, reason };
    return queueForModeration(req, "create", rest, null, null, reason);
  }

  // Signed in and not blocked: direct write. A repeat of a create this
  // account made moments ago returns that toilet (LooService.create).
  const id = generateLooId();
  const created = await looService.create(id, rest, writeActor(user, req.env));
  if (!created) throw new Error(`Failed to reload loo ${id} after creation`);
  directChange(req, admin, created.id);
  return { status: "created", loo: created };
};

/** PUT /loos/:id */
export const updateLoo = async (
  req: WriteRequest,
  id: string,
  body: UpdateBody,
): Promise<UpdateResult> => {
  const { user, looService } = req;
  const { baseUpdatedAt, ...mutation } = body;

  const admin = await req.isConfirmedAdmin();
  if (!admin) {
    const refusal = checkNonAdminFields(mutation);
    if (refusal) return refused(refusal);
  }

  const decision = await decideWrite(req, admin);
  const refusal = signInRefused(decision);
  if (refusal) return refusal;
  const actor = writeActor(user, req.env);

  // A direct edit retries when a concurrent write lands between its read and
  // its update. A queued one is answered on the first pass: it writes nothing.
  for (let attempt = 1; attempt <= MAX_UPDATE_ATTEMPTS; attempt++) {
    const existing = await looService.getMutationBase(id);
    // PUT never creates, for admins too: an unknown id, or a toilet that went
    // away since the last attempt, is a 404. New toilets are POSTed.
    if (!existing) return { status: "not_found" };

    if (isStaleBase(baseUpdatedAt, existing.updatedAt)) {
      return { status: "conflict", current: stripAreaId(existing) };
    }

    // `diff` is what the caller changed; `changes` is what would be written. They
    // differ only when an admin puts a toilet back on the map (planUpdate).
    const { diff, changes } = planUpdate(mutation, existing);

    if (!admin) {
      // Checked on the diff, so an unchanged location never blocks other edits.
      const refusal = checkNonAdminLocation(changes.location);
      if (refusal) return refused(refusal);
    }

    if (!decision.direct) {
      // Blocked, block status unknown, or queue mode: queue the diff for
      // approval.
      if (isEmptyMutation(diff)) return { status: "unchanged" };
      return queueForModeration(
        req,
        "update",
        diff,
        id,
        baseUpdatedAt ?? existing.updatedAt,
        queueReason(decision),
      );
    }

    // Signed in and not blocked: direct write. Only non-admins are queued
    // below. They cannot send `active`, so `changes` is `diff`.
    if (!admin && isLargeMove(existing.location, changes.location)) {
      // A big move goes to a moderator even from a trusted contributor.
      return queueForModeration(
        req,
        "update",
        diff,
        id,
        baseUpdatedAt ?? existing.updatedAt,
        "large_move",
      );
    }

    if (isEmptyMutation(changes)) return { status: "saved", loo: stripAreaId(existing) };

    // Guard the write with the version we diffed against so a concurrent
    // edit between read and write is never silently overwritten. A move
    // counts toward the daily cap, so it is written under the cap's lock.
    const update = (tx?: Prisma.TransactionClient) =>
      updateFromBase(looService, id, changes, actor, existing, tx);
    const capped = isMove(existing.location, changes.location)
      ? await writeUnderDailyCap(req, admin, update)
      : { overCap: false as const, result: await update() };
    if (capped.overCap) {
      return queueForModeration(
        req,
        "update",
        diff,
        id,
        baseUpdatedAt ?? existing.updatedAt,
        "daily_cap",
        capped.cap,
      );
    }
    const result = capped.result;

    if (result.status === "updated") {
      if (!result.loo) throw new Error(`Failed to reload loo ${id} after update`);
      // Only an admin can take a toilet off the map with PUT.
      if (changes.active === false && existing.active !== false) req.alerts.removal(id);
      directChange(req, admin, id);
      return { status: "saved", loo: result.loo };
    }

    // The record changed (or vanished) under us. A client that sent a base
    // version gets an explicit conflict; otherwise re-read and re-diff.
    if (baseUpdatedAt !== undefined) {
      const current = await looService.getMutationBase(id);
      if (current) return { status: "conflict", current: stripAreaId(current) };
    }
  }

  // Every attempt lost. A toilet that has since gone is answered as an
  // unknown id is: there is no current version to show.
  const current = await looService.getById(id);
  return current ? { status: "conflict", current } : { status: "not_found" };
};

/** POST /loos/:id/report */
export const reportLoo = async (
  req: WriteRequest,
  id: string,
  body: ReportBody,
): Promise<ReportResult> => {
  const { user, looService } = req;
  const { baseUpdatedAt, ...input } = body;

  const admin = await req.isConfirmedAdmin();
  const decision = await decideWrite(req, admin);
  const refusal = signInRefused(decision);
  if (refusal) return refusal;
  let reason: QueueReason | undefined = queueReason(decision);
  let dailyCap: number | undefined;
  if (decision.direct) {
    const actor = writeActor(user, req.env);
    const capped = await writeUnderDailyCap(req, admin, (tx) =>
      looService.report(id, input, actor, { baseUpdatedAt, tx }),
    );
    if (!capped.overCap) {
      if (capped.result.status === "updated") {
        req.alerts.removal(id);
        directChange(req, admin, id);
      }
      return capped.result;
    }
    reason = "daily_cap";
    dailyCap = capped.cap;
  }

  const checked = await looService.checkReport(id, input, { baseUpdatedAt });
  if (checked.status !== "ok") return checked;

  const payload = {
    reason: input.reason,
    ...(input.details ? { details: input.details } : {}),
    ...(input.duplicateOf ? { duplicateOf: input.duplicateOf } : {}),
  };
  return queueForModeration(
    req,
    "remove",
    payload,
    id,
    baseUpdatedAt ?? checked.base.updatedAt,
    reason,
    dailyCap,
  );
};

/** POST /loos/:id/restore */
export const restoreLoo = async (
  req: WriteRequest,
  id: string,
  body: RestoreBody,
): Promise<RestoreResult> => {
  const { user, looService } = req;
  const { baseUpdatedAt, details } = body;

  const admin = await req.isConfirmedAdmin();
  const decision = await decideWrite(req, admin);
  const refusal = signInRefused(decision);
  if (refusal) return refusal;
  let reason: QueueReason | undefined = queueReason(decision);
  let dailyCap: number | undefined;
  if (decision.direct) {
    // A restore counts toward the daily cap, as a removal does.
    const actor = writeActor(user, req.env);
    const capped = await writeUnderDailyCap(req, admin, (tx) =>
      looService.restore(id, actor, { baseUpdatedAt, tx }),
    );
    if (!capped.overCap) {
      const result = capped.result;
      if (result.status === "updated") directChange(req, admin, id);
      // `details` is a note for moderators; a direct restore has no
      // moderator and no field to store it in, so it is not kept. Say so
      // rather than drop it silently.
      if (result.status === "updated" && details) {
        return { status: "details_ignored", loo: result.loo };
      }
      return result;
    }
    reason = "daily_cap";
    dailyCap = capped.cap;
  }

  const checked = await looService.checkRestore(id, { baseUpdatedAt });
  if (checked.status !== "ok") return checked;

  return queueForModeration(
    req,
    "restore",
    details ? { details } : {},
    id,
    baseUpdatedAt ?? checked.base.updatedAt,
    reason,
    dailyCap,
  );
};

/** POST /loos/:id/verify */
export const verifyLoo = async (
  req: WriteRequest,
  id: string,
): Promise<RateLimited | VerifyResult> => {
  // A verify has no admin-only rule: whether the caller is an admin matters
  // only in queue mode, so only then is it asked.
  const admin = req.writeMode === "queue" && (await req.isConfirmedAdmin());

  // In queue mode a non-admin still verifies, but under the queued-write limit;
  // so does anyone not signed in (refused other writes): verifying a toilet
  // needs no account.
  if (!(await decideWrite(req, admin)).direct) {
    if (await req.queuedWriteLimited()) return { status: "rate_limited" };
  }

  return req.looService.verify(id, req.user?.sub ?? null);
};
