/**
 * Approving a queued change (POST /admin/pending/:id/approve): applies it as its submitter
 * inside the review transaction, or rolls back and leaves it pending when the toilet changed
 * since the moderator reviewed it, a removal's duplicate target is invalid, or the stored
 * payload cannot be read. Approving chosen fields of one or more edits to a toilet
 * (POST /admin/pending/approve-fields) applies each edit, oldest first, through the same steps,
 * limited to its chosen fields, in one transaction, and rejects the block's other edits. The admin page
 * (src/admin/pages/pending/index.tsx) turns the result into a notice. docs/write-safety.md,
 * "Moderation", is the specification.
 */
import type { Prisma } from "../../prisma";
import { logger } from "../../utils/logger";
import { generateLooId } from "../loo";
import { isEmptyMutation, isStaleBase } from "../loo/diff";
import type { LooService, StateChangeResult } from "../loo/loo.service";
import { ANONYMOUS_CONTRIBUTOR, type WriteActor } from "../loo/persistence";
import { lockForStateChange } from "../loo/state-change";
import type { LooMutationAttributes } from "../loo/types";
import type { PayloadIssue, PendingChange } from "../pending-change/payloads";
import type {
  PendingChangeService,
  ReviewApplyOutcome,
  ReviewResult,
} from "../pending-change/pending-change.service";
import { planUpdate, updateFromBase } from "./update-steps";

/** What an approval recorded, as the queue page's notice names it. */
type ApprovalDetail = "approved" | "approved-noop" | "loo-missing";

type FieldKey = keyof LooMutationAttributes;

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
 * Thrown to roll back (apply nothing, keep every change pending) when a choice of fields does
 * not fit the changes it names: a change that is not an edit, a field it does not set, or edits
 * to different toilets.
 */
class SelectionRefusedError extends Error {}

/**
 * Thrown to roll back (keep the change pending, write nothing) when a change's stored payload
 * no longer fits the current schema. If the reader is ever wrong about a row, the submitter's
 * change is still in the queue; a moderator can reject it by hand. Carries only where the
 * payload failed, never what it holds.
 */
class UnreadablePayloadError extends Error {
  constructor(
    readonly change: Pick<PendingChange, "id" | "type">,
    readonly issues: PayloadIssue[],
  ) {
    super("Unreadable pending change payload");
  }
}

/**
 * Maps a report/restore applied during approval to the recorded outcome. Conflicts and invalid
 * duplicates roll the claim back so the change stays pending for re-review.
 */
const stateChangeOutcome = (result: StateChangeResult): ReviewApplyOutcome<ApprovalDetail> => {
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

/**
 * What approving a change did: the review's result, or why the review rolled back and left the
 * change pending.
 */
export type ApprovalResult =
  | ReviewResult<ApprovalDetail>
  /** The toilet changed since the moderator reviewed it. */
  | { status: "conflict" }
  /** A removal's duplicate target is no longer valid. */
  | { status: "duplicate_invalid" }
  /** The stored payload does not fit the current schema (logged). */
  | { status: "unreadable" };

/**
 * Applies a claimed change as its submitter, inside the review transaction. `reviewedUpdatedAt`
 * is the version the moderator reviewed (absent: no check). `only`, for an edit, limits it to
 * those fields: the others are never written, whatever the stored payload holds.
 */
const applyClaimed = async (
  looService: LooService,
  tx: Prisma.TransactionClient,
  change: PendingChange,
  reviewedUpdatedAt: string | undefined,
  only?: ReadonlySet<FieldKey>,
): Promise<ReviewApplyOutcome<ApprovalDetail>> => {
  // Credit the submitter, never the moderator: their contributor name,
  // or "Anonymous" when there is none. That is a change sent without an
  // account, before one was needed (a signed-in one always has a name:
  // extractContributor falls back to the sub), or a row queued before
  // submitted_by was recorded. The account (sub) is the submitter's too
  // (null for those).
  const actor: WriteActor = {
    contributor: change.submitted_by ?? ANONYMOUS_CONTRIBUTOR,
    sub: change.submitter_sub ?? null,
  };

  // A change the current schema cannot read is never applied or closed here, whatever
  // else is true of it: it stays pending for a moderator to reject.
  if (!change.ok) throw new UnreadablePayloadError(change, change.issues);

  // Fields can be chosen only from an edit, and only fields it sets.
  if (
    only &&
    (change.type !== "update" ||
      only.size === 0 ||
      [...only].some((field) => change.fields[field] === undefined))
  ) {
    throw new SelectionRefusedError();
  }

  if (change.type === "create") {
    // Never a toilet without a location: one queued before POST required it is unreadable.
    await looService.createInTransaction(tx, generateLooId(), change.fields, actor);
    return { status: "approved", detail: "approved" };
  }

  if (!change.loo_id) return { status: "rejected", detail: "loo-missing" };

  // Lock before the read, so the version checked below is the one a removal or restore changes.
  // (An edit's write is guarded by the version it was diffed against.)
  if (change.type !== "update") {
    const duplicateOf = change.type === "remove" ? change.fields.duplicateOf : undefined;
    await lockForStateChange(tx, change.loo_id, duplicateOf ?? null);
  }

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
    if (current.active !== true) return { status: "approved", detail: "approved-noop" };
    return stateChangeOutcome(await looService.report(change.loo_id, change.fields, actor, { tx }));
  }

  if (change.type === "restore") {
    if (current.active === true) return { status: "approved", detail: "approved-noop" };
    return stateChangeOutcome(await looService.restore(change.loo_id, actor, { tx }));
  }

  // Re-diff the stored payload (only the chosen fields, when some were chosen) against the
  // current record, so fields that already match (e.g. after an intervening edit) are not
  // rewritten.
  const fields = only
    ? (Object.fromEntries(
        Object.entries(change.fields).filter(([field]) => only.has(field as FieldKey)),
      ) as LooMutationAttributes)
    : change.fields;
  const { changes } = planUpdate(fields, current);
  if (isEmptyMutation(changes)) return { status: "approved", detail: "approved-noop" };

  // Strict update: never inserts, and only applies to the version we diffed.
  const updated = await updateFromBase(looService, change.loo_id, changes, actor, current, tx);
  if (updated.status === "not_found") return { status: "rejected", detail: "loo-missing" };
  if (updated.status === "conflict") throw new ApprovalConflictError();
  return { status: "approved", detail: "approved" };
};

/** What an approval that rolled back means for the caller, or the error to rethrow. */
const rolledBack = (error: unknown) => {
  if (error instanceof ApprovalConflictError) return { status: "conflict" } as const;
  if (error instanceof DuplicateInvalidError) return { status: "duplicate_invalid" } as const;
  if (error instanceof UnreadablePayloadError) {
    logger.warn("Left a queued change pending: its payload could not be read", {
      changeId: error.change.id,
      type: error.change.type,
      issues: error.issues,
    });
    return { status: "unreadable" } as const;
  }
  throw error;
};

/**
 * Approves pending change `id` for `reviewedBy` (the moderator), applying it inside the review
 * transaction as its submitter. `reviewedUpdatedAt` is the version the moderator reviewed:
 * absent means no check; otherwise approval only applies to that exact version.
 */
export const approvePendingChange = async (
  {
    looService,
    pendingChangeService,
  }: { looService: LooService; pendingChangeService: PendingChangeService },
  id: string,
  reviewedBy: string,
  reviewedUpdatedAt: string | undefined,
): Promise<ApprovalResult> => {
  try {
    return await pendingChangeService.review<ApprovalDetail>(
      id,
      "approved",
      reviewedBy,
      (tx, change) => applyClaimed(looService, tx, change, reviewedUpdatedAt),
    );
  } catch (error) {
    return rolledBack(error);
  }
};

/** A field a moderator chose to take from a queued edit. */
export type FieldChoice = { changeId: string; field: FieldKey };

/** What approving chosen fields did: as {@link ApprovalResult}, or why nothing was applied. */
export type FieldApprovalResult =
  | Exclude<ApprovalResult, { status: "approved" | "rejected" }>
  | { status: "approved"; detail: ApprovalDetail }
  /** Nothing was taken: every listed edit was rejected, and nothing written to the toilet. */
  | { status: "rejected" }
  /** No field was chosen, and no edits were listed. */
  | { status: "nothing_chosen" }
  /** The choice does not fit the changes it names (see SelectionRefusedError). */
  | { status: "refused" };

/** What each change of an approve-fields request recorded: as approval does, or a rejection. */
type FieldDetail = ApprovalDetail | "rejected";

/**
 * Decides queued edits to one toilet from the fields a moderator chose, in one transaction,
 * oldest first. Each edit with a field chosen is applied as {@link approvePendingChange} applies
 * it, but limited to its chosen fields, as its own submitter, and closed as approved: its other
 * fields are dropped. `listed`, from a block, names every edit the moderator decided: one of
 * them with no field chosen is rejected, as the queue's Reject rejects it. Without `listed` (a
 * single card), only the edits with a field chosen are touched. Either all of it happens or
 * none of it: the toilet having changed since `reviewedUpdatedAt` (the version the moderator
 * reviewed), a change already reviewed, an unreadable one, or a choice that does not fit
 * (`refused`: a change that is not an edit, another toilet's, a field it does not set, or a
 * chosen change missing from `listed`) leaves every change pending. The toilet's row is locked
 * (`FOR UPDATE`) before the first change reads it and checks that version, so until the
 * transaction ends nobody else can write to it: every later edit reads the checked version, or
 * this approval's own writes.
 */
export const approveChosenFields = async (
  {
    looService,
    pendingChangeService,
  }: { looService: LooService; pendingChangeService: PendingChangeService },
  choices: FieldChoice[],
  reviewedBy: string,
  reviewedUpdatedAt: string,
  listed?: readonly string[],
): Promise<FieldApprovalResult> => {
  if (choices.length === 0 && !listed?.length) return { status: "nothing_chosen" };
  const chosen = new Map<string, Set<FieldKey>>();
  for (const { changeId, field } of choices) {
    const fields = chosen.get(changeId) ?? new Set<FieldKey>();
    fields.add(field);
    chosen.set(changeId, fields);
  }
  if (listed && [...chosen.keys()].some((id) => !listed.includes(id))) {
    return { status: "refused" };
  }
  const rejecting = new Set((listed ?? []).filter((id) => !chosen.has(id)));

  // The reviewed version is one toilet's, as the page showed it: every change must be to it.
  // The first change locks the row; the version is checked once, before anything is decided. A
  // no-op edit writes nothing, so the lock, not a write, is what keeps the version the later
  // edits read the one that was checked.
  let looId: string | null | undefined;
  let checked = false;
  try {
    const result = await pendingChangeService.approveAll<FieldDetail>(
      [...chosen.keys(), ...rejecting],
      reviewedBy,
      async (tx, change) => {
        if (looId === undefined) {
          looId = change.loo_id;
          if (looId) await tx.$queryRaw`SELECT id FROM toilets WHERE id = ${looId} FOR UPDATE`;
        } else if (change.loo_id !== looId) throw new SelectionRefusedError();

        if (!rejecting.has(change.id)) {
          const reviewed = checked ? undefined : reviewedUpdatedAt;
          checked = true;
          return applyClaimed(looService, tx, change, reviewed, chosen.get(change.id));
        }

        // Decided with nothing taken: rejected, as long as it is a readable edit of this toilet.
        if (change.type !== "update") throw new SelectionRefusedError();
        if (!change.ok) throw new UnreadablePayloadError(change, change.issues);
        if (!checked && change.loo_id) {
          const current = await looService.getMutationBase(change.loo_id, tx);
          if (current && reviewedVersionChanged(reviewedUpdatedAt, current.updatedAt)) {
            throw new ApprovalConflictError();
          }
        }
        checked = true;
        return { status: "rejected", detail: "rejected" };
      },
      rejecting,
    );
    if (result.status !== "reviewed") return result;
    const details = result.results.map(({ detail }) => detail);
    if (details.includes("approved")) return { status: "approved", detail: "approved" };
    if (details.includes("loo-missing")) return { status: "approved", detail: "loo-missing" };
    if (details.includes("approved-noop")) return { status: "approved", detail: "approved-noop" };
    return { status: "rejected" };
  } catch (error) {
    if (error instanceof SelectionRefusedError) return { status: "refused" };
    return rolledBack(error);
  }
};
