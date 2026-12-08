/**
 * The steps a direct PUT /loos/:id (write-pipeline.ts) and an approved update
 * (approval.ts) share once they have read the toilet as it is now (`base`):
 * what the edit would change, and the write that applies only to that version.
 * Who the write is credited to, and whether it runs in the review's
 * transaction, stay with the caller.
 */
import type { Prisma } from "../../prisma";
import { clearRemovalOnReactivate, diffMutation } from "../loo/diff";
import type { LooMutationBase, LooService } from "../loo/loo.service";
import type { WriteActor } from "../loo/persistence";
import type { LooMutationAttributes } from "../loo/types";

/**
 * The fields of `mutation` that differ from `base` (`diff`), and what would be
 * written (`changes`: putting a toilet back on the map also clears its removal).
 */
export const planUpdate = <M extends LooMutationAttributes>(mutation: M, base: LooMutationBase) => {
  const diff = diffMutation(mutation, base);
  return { diff, changes: clearRemovalOnReactivate(diff, base) };
};

/**
 * Writes `changes` only if the toilet is still at `base`'s version, so an edit
 * made since `base` was read is never silently overwritten. Never inserts.
 */
export const updateFromBase = (
  looService: LooService,
  id: string,
  changes: LooMutationAttributes,
  actor: WriteActor,
  base: LooMutationBase,
  tx?: Prisma.TransactionClient,
) => looService.updateExisting(id, changes, actor, { expectedUpdatedAt: base.updatedAt, tx });
