/**
 * Approving a queued change (POST /admin/pending/:id/approve): applies it as its submitter
 * inside the review transaction, or rolls back and leaves it pending when the toilet changed
 * since the moderator reviewed it, a removal's duplicate target is invalid, or the stored
 * payload cannot be read. The admin page (src/admin/pages/pending/index.tsx) turns the result
 * into a notice. docs/write-safety.md, "Moderation", is the specification.
 */
import { logger } from "../../utils/logger";
import { generateLooId } from "../loo";
import { isEmptyMutation, isStaleBase } from "../loo/diff";
import type { LooService, StateChangeResult } from "../loo/loo.service";
import { ANONYMOUS_CONTRIBUTOR, type WriteActor } from "../loo/persistence";
import {
  type PayloadIssue,
  parseCreatePayload,
  parseMutationPayload,
  parseRemovePayload,
  pendingPayloadIssues,
  type ReadPayload,
} from "../pending-change/payloads";
import type {
  PendingChangeRow,
  PendingChangeService,
  ReviewApplyOutcome,
  ReviewResult,
} from "../pending-change/pending-change.service";
import { planUpdate, updateFromBase } from "./update-steps";

/** What an approval recorded, as the queue page's notice names it. */
type ApprovalDetail = "approved" | "approved-noop" | "loo-missing";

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
const readOrRollBack = <T>(change: PendingChangeRow, read: ReadPayload<T>): T => {
  if (!read.ok) throw new UnreadablePayloadError(change, read.issues);
  return read.fields;
};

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
          // Never a toilet without a location: one queued before POST required it is unreadable.
          const payload = readOrRollBack(change, parseCreatePayload(change.payload));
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
        const { changes } = planUpdate(payload, current);
        if (isEmptyMutation(changes)) return { status: "approved", detail: "approved-noop" };

        // Strict update: never inserts, and only applies to the version we diffed.
        const updated = await updateFromBase(
          looService,
          change.loo_id,
          changes,
          actor,
          current,
          tx,
        );
        if (updated.status === "not_found") return { status: "rejected", detail: "loo-missing" };
        if (updated.status === "conflict") throw new ApprovalConflictError();
        return { status: "approved", detail: "approved" };
      },
    );
  } catch (error) {
    if (error instanceof ApprovalConflictError) return { status: "conflict" };
    if (error instanceof DuplicateInvalidError) return { status: "duplicate_invalid" };
    if (error instanceof UnreadablePayloadError) {
      logger.warn("Left a queued change pending: its payload could not be read", {
        changeId: error.change.id,
        type: error.change.type,
        issues: error.issues,
      });
      return { status: "unreadable" };
    }
    throw error;
  }
};
