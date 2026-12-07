/**
 * Handlers for the review queue: list, approve, reject. The page is view.tsx; labels and
 * value formatting are format.ts.
 */
import { generateLooId } from "../../../services/loo";
import {
  clearRemovalOnReactivate,
  diffMutation,
  isEmptyMutation,
  isStaleBase,
} from "../../../services/loo/diff";
import type { StateChangeResult } from "../../../services/loo/loo.service";
import { ANONYMOUS_CONTRIBUTOR, type WriteActor } from "../../../services/loo/persistence";
import {
  type PayloadIssue,
  parseMutationPayload,
  parseRemovePayload,
  pendingPayloadIssues,
  type ReadPayload,
} from "../../../services/pending-change/payloads";
import type {
  PendingChangeRow,
  PendingOrder,
  ReviewApplyOutcome,
  ReviewResult,
} from "../../../services/pending-change/pending-change.service";
import { getWriteMode } from "../../../services/write-mode";
import type { AppContext } from "../../../types";
import { logger } from "../../../utils/logger";
import { siteUrl } from "../../utils/site-url";
import { type NoticeCode, PendingPageView, pendingHref, REVIEWED_VERSION_FIELD } from "./view";

const parsePage = (value: unknown) => {
  const page = typeof value === "string" ? Number.parseInt(value, 10) : Number.NaN;
  return Number.isFinite(page) && page > 0 ? page : 1;
};

/** Oldest first unless the newest are asked for: it is a queue. */
const parseOrder = (value: unknown): PendingOrder => (value === "newest" ? "newest" : "oldest");

type ReturnTo = { page: number; order: PendingOrder };

/** The queue page an approve or reject form came from (hidden fields), so it returns there. */
const returnToFrom = (body: Record<string, unknown>): ReturnTo => ({
  page: parsePage(body.page),
  order: parseOrder(body.order),
});

const redirectWithNotice = (
  c: AppContext,
  notice: NoticeCode,
  back: ReturnTo = { page: 1, order: "oldest" },
) => {
  const href = pendingHref(back.page, back.order);
  return c.redirect(`${href}${href.includes("?") ? "&" : "?"}notice=${notice}`);
};

const formBody = async (c: AppContext): Promise<Record<string, unknown>> => {
  try {
    return await c.req.parseBody();
  } catch {
    return {};
  }
};

/** Approve and reject while the write kill switch is read-only: nothing changes. */
export const pendingReadOnly = async (c: AppContext) =>
  redirectWithNotice(c, "read-only", returnToFrom(await formBody(c)));

export const pendingList = async (c: AppContext) => {
  const order = parseOrder(c.req.query("order"));
  const page = await c.get("pendingChangeService").listPending({
    page: parsePage(c.req.query("page")),
    order,
  });

  // One read for every toilet on the page, and for the toilets removals say they duplicate.
  const ids = new Set<string>();
  for (const row of page.rows) {
    if (row.loo_id) ids.add(row.loo_id);
    if (row.type === "remove") {
      const removal = parseRemovePayload(row.payload);
      if (removal.ok && removal.fields.duplicateOf) ids.add(removal.fields.duplicateOf);
    }
  }
  const looService = c.get("looService");
  const loos = new Map(
    (ids.size ? await looService.getByIds([...ids]) : []).map((loo) => [loo.id, loo]),
  );

  // The public response has no area id, so changes that set an area need it read separately:
  // the toilet's area now (to skip an unchanged area) and the proposed area's name.
  const areaLooIds = new Set<string>();
  const areaIds = new Set<string>();
  for (const row of page.rows) {
    if (row.type !== "update" && row.type !== "create") continue;
    const payload = parseMutationPayload(row.payload);
    if (!payload.ok) continue;
    const { areaId } = payload.fields;
    if (areaId === undefined) continue;
    if (row.loo_id) areaLooIds.add(row.loo_id);
    if (typeof areaId === "string") areaIds.add(areaId);
  }
  const { looAreas, areaNames } =
    areaLooIds.size || areaIds.size
      ? await looService.getAreaContext([...areaLooIds], [...areaIds])
      : { looAreas: new Map<string, string | null>(), areaNames: new Map<string, string | null>() };

  const items = page.rows.map((row) => {
    const removal = row.type === "remove" ? parseRemovePayload(row.payload) : null;
    const duplicateOf = removal?.ok ? removal.fields.duplicateOf : null;
    return {
      row,
      current: row.loo_id ? loos.get(row.loo_id) : undefined,
      duplicate: duplicateOf ? loos.get(duplicateOf) : undefined,
      areas: {
        currentAreaId:
          row.loo_id && looAreas.has(row.loo_id) ? looAreas.get(row.loo_id) : undefined,
        areaNames,
      },
    };
  });

  return c.html(
    PendingPageView({
      page,
      order,
      items,
      notice: c.req.query("notice"),
      readOnly: (await getWriteMode(c.env)) === "read-only",
      now: new Date(),
      siteLink: (path) => siteUrl(c, path),
    }),
  );
};

/**
 * True when the record has changed since the moderator reviewed it, i.e. the preview they
 * approved no longer reflects what approval would write.
 */
const reviewedVersionChanged = (reviewed: string, currentUpdatedAt: string | null): boolean =>
  reviewed === "" ? currentUpdatedAt !== null : isStaleBase(reviewed, currentUpdatedAt);

/** Thrown inside the review transaction to roll back when a concurrent edit is detected. */
class ApprovalConflictError extends Error {}

/** Thrown to roll back (keep the change pending) when a removal's duplicate target is invalid. */
class DuplicateInvalidError extends Error {}

/**
 * Thrown to roll back (keep the change pending, write nothing) when a change's stored payload
 * no longer fits the current schema. If the reader is ever wrong about a row, the submitter's
 * change is still in the queue; a moderator can reject it by hand. Carries only where the
 * payload failed, never what it holds.
 */
class UnreadablePayloadError extends Error {
  constructor(
    readonly change: Pick<PendingChangeRow, "id" | "type">,
    readonly issues: PayloadIssue[],
  ) {
    super("Unreadable pending change payload");
  }
}

/** A stored payload's fields, or {@link UnreadablePayloadError} to roll the approval back. */
const readOrRollBack = <T,>(change: PendingChangeRow, read: ReadPayload<T>): T => {
  if (!read.ok) throw new UnreadablePayloadError(change, read.issues);
  return read.fields;
};

/**
 * Maps a report/restore applied during approval to the recorded outcome. Conflicts and invalid
 * duplicates roll the claim back so the change stays pending for re-review.
 */
const stateChangeOutcome = (result: StateChangeResult): ReviewApplyOutcome<NoticeCode> => {
  switch (result.status) {
    case "updated":
      return { status: "approved", detail: "approved" };
    case "already_removed":
    case "not_removed":
      return { status: "approved", detail: "approved-noop" };
    case "not_found":
      return { status: "rejected", detail: "loo-missing" };
    case "conflict":
      throw new ApprovalConflictError();
    case "invalid_duplicate":
      throw new DuplicateInvalidError();
  }
};

export const pendingApprove = async (c: AppContext) => {
  const id = c.req.param("id");
  if (!id) {
    return c.text("Invalid id", 400);
  }
  const user = c.get("user");
  const pendingChangeService = c.get("pendingChangeService");
  const looService = c.get("looService");

  // The version the moderator reviewed. Absent (e.g. a scripted POST) means
  // no check; otherwise approval only applies to that exact version.
  const body = await formBody(c);
  const back = returnToFrom(body);
  const reviewedField = body[REVIEWED_VERSION_FIELD];
  const reviewedUpdatedAt = typeof reviewedField === "string" ? reviewedField : undefined;

  let result: ReviewResult<NoticeCode>;
  try {
    result = await pendingChangeService.review<NoticeCode>(
      id,
      "approved",
      user?.sub ?? "admin",
      async (tx, change) => {
        // Credit the submitter, never the moderator: their contributor name,
        // or "Anonymous" when there is none. That is an anonymous submission
        // (a signed-in one always has a name: extractContributor falls back
        // to the sub), or a row queued before submitted_by was recorded. The
        // account (sub) is the submitter's too (null when anonymous).
        const actor: WriteActor = {
          contributor: change.submitted_by ?? ANONYMOUS_CONTRIBUTOR,
          sub: change.submitter_sub ?? null,
        };

        // A change the current schema cannot read is never applied or closed here, whatever
        // else is true of it: it stays pending for a moderator to reject.
        const issues = pendingPayloadIssues(change);
        if (issues) throw new UnreadablePayloadError(change, issues);

        if (change.type === "create") {
          const payload = readOrRollBack(change, parseMutationPayload(change.payload));
          await looService.createInTransaction(tx, generateLooId(), payload, actor);
          return { status: "approved", detail: "approved" };
        }

        if (!change.loo_id) return { status: "rejected", detail: "loo-missing" };

        // Re-read the record as it is now, inside the claim's transaction.
        const current = await looService.getMutationBase(change.loo_id, tx);
        if (!current) return { status: "rejected", detail: "loo-missing" };

        // The moderator approved a preview computed from an older version.
        // Roll back the claim so the change stays pending for re-review.
        if (
          reviewedUpdatedAt !== undefined &&
          reviewedVersionChanged(reviewedUpdatedAt, current.updatedAt)
        ) {
          throw new ApprovalConflictError();
        }

        if (change.type === "remove") {
          const removal = readOrRollBack(change, parseRemovePayload(change.payload));
          if (current.active !== true) return { status: "approved", detail: "approved-noop" };
          return stateChangeOutcome(await looService.report(change.loo_id, removal, actor, { tx }));
        }

        if (change.type === "restore") {
          if (current.active === true) return { status: "approved", detail: "approved-noop" };
          return stateChangeOutcome(await looService.restore(change.loo_id, actor, { tx }));
        }

        const payload = readOrRollBack(change, parseMutationPayload(change.payload));

        // Re-diff the stored payload against the current record, so fields
        // that already match (e.g. after an intervening edit) are not rewritten.
        const changes = clearRemovalOnReactivate(diffMutation(payload, current), current);
        if (isEmptyMutation(changes)) return { status: "approved", detail: "approved-noop" };

        // Strict update: never inserts, and only applies to the version we diffed.
        const updated = await looService.updateExisting(change.loo_id, changes, actor, {
          tx,
          expectedUpdatedAt: current.updatedAt,
        });
        if (updated.status === "not_found") return { status: "rejected", detail: "loo-missing" };
        if (updated.status === "conflict") throw new ApprovalConflictError();
        return { status: "approved", detail: "approved" };
      },
    );
  } catch (error) {
    if (error instanceof ApprovalConflictError) return redirectWithNotice(c, "conflict", back);
    if (error instanceof DuplicateInvalidError) {
      return redirectWithNotice(c, "duplicate-invalid", back);
    }
    if (error instanceof UnreadablePayloadError) {
      logger.warn("Left a queued change pending: its payload could not be read", {
        changeId: error.change.id,
        type: error.change.type,
        issues: error.issues,
      });
      return redirectWithNotice(c, "unreadable", back);
    }
    throw error;
  }

  if (result.status === "not_found") return redirectWithNotice(c, "not-found", back);
  if (result.status === "already_reviewed") {
    return redirectWithNotice(c, "already-reviewed", back);
  }
  return redirectWithNotice(c, result.detail ?? "approved", back);
};

export const pendingReject = async (c: AppContext) => {
  const id = c.req.param("id");
  if (!id) {
    return c.text("Invalid id", 400);
  }
  const back = returnToFrom(await formBody(c));
  const user = c.get("user");
  // Note where an unreadable change failed, so a rejected one leaves a trace in the logs.
  const result = await c
    .get("pendingChangeService")
    .review(id, "rejected", user?.sub ?? "admin", (_tx, change) => {
      const issues = pendingPayloadIssues(change);
      return Promise.resolve({
        status: "rejected" as const,
        detail: issues && { type: change.type, issues },
      });
    });

  if (result.status === "not_found") return redirectWithNotice(c, "not-found", back);
  if (result.status === "already_reviewed") {
    return redirectWithNotice(c, "already-reviewed", back);
  }
  if (result.detail) {
    logger.warn("Rejected a queued change whose payload could not be read", {
      changeId: id,
      type: result.detail.type,
      issues: result.detail.issues,
    });
  }
  return redirectWithNotice(c, "rejected", back);
};
