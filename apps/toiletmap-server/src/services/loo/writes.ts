import type { Prisma, PrismaClientInstance } from "../../prisma";
import type { LooService } from "./loo.service";
import { mapMutationToPrismaData } from "./mutation";
import { insertLoo, updateLoo, type WriteActor } from "./persistence";
import type { LooMutationAttributes, LooResponse } from "./types";

export type UpdateExistingResult =
  | { status: "updated"; loo: LooResponse | null }
  | { status: "not_found" }
  | { status: "conflict" };

/** The service calls the writes make, to reload what they wrote. */
type WriteService = Pick<LooService, "getById" | "getMutationBase">;

/**
 * Creates a new loo.
 *
 * @param id - The ID for the new loo.
 * @param mutation - The attributes to set on the loo.
 * @param actor - Who the write is attributed to (contributor name and Auth0 sub).
 */
export async function create(
  prisma: PrismaClientInstance,
  service: WriteService,
  id: string,
  mutation: LooMutationAttributes,
  actor: WriteActor,
): Promise<LooResponse | null> {
  const dataForCreate = mapMutationToPrismaData(mutation, {
    forCreate: true,
  });

  await prisma.$transaction(async (tx) => {
    await insertLoo({
      tx,
      id,
      data: dataForCreate,
      mutation,
      actor,
    });
  });

  return service.getById(id);
}

/**
 * Inserts a new loo inside a caller-owned transaction. The caller is
 * responsible for reloading the record after the transaction commits.
 */
export async function createInTransaction(
  tx: Prisma.TransactionClient,
  id: string,
  mutation: LooMutationAttributes,
  actor: WriteActor,
): Promise<void> {
  await insertLoo({
    tx,
    id,
    data: mapMutationToPrismaData(mutation, { forCreate: true }),
    mutation,
    actor,
  });
}

/**
 * Strictly updates an existing loo. Unlike {@link upsert}, this never inserts:
 * if the loo does not exist the result is `not_found`.
 *
 * @param options.expectedUpdatedAt - Optimistic-concurrency token (the
 *   `updatedAt` the change was computed against). When supplied and the row
 *   has been modified since, nothing is written and the result is `conflict`.
 * @param options.tx - Run inside a caller-owned transaction. The returned
 *   `loo` is then read through that transaction.
 */
export async function updateExisting(
  prisma: PrismaClientInstance,
  service: WriteService,
  id: string,
  mutation: LooMutationAttributes,
  actor: WriteActor,
  options: { expectedUpdatedAt?: string | null; tx?: Prisma.TransactionClient } = {},
): Promise<UpdateExistingResult> {
  const { expectedUpdatedAt, tx: outerTx } = options;
  const expected =
    expectedUpdatedAt === undefined
      ? undefined
      : expectedUpdatedAt === null
        ? null
        : new Date(expectedUpdatedAt);

  const run = async (tx: Prisma.TransactionClient): Promise<UpdateExistingResult> => {
    const updatedCount = await updateLoo({
      tx,
      id,
      data: mapMutationToPrismaData(mutation, { forCreate: false }),
      mutation,
      actor,
      expectedUpdatedAt: expected,
    });

    if (updatedCount > 0) return { status: "updated", loo: null };

    const stillExists = await tx.toilets.findUnique({ where: { id }, select: { id: true } });
    return stillExists ? { status: "conflict" } : { status: "not_found" };
  };

  if (outerTx) {
    const result = await run(outerTx);
    if (result.status !== "updated") return result;
    const base = await service.getMutationBase(id, outerTx);
    if (!base) return { status: "updated", loo: null };
    const { areaId: _areaId, ...loo } = base;
    return { status: "updated", loo };
  }

  const result = await prisma.$transaction(run);
  if (result.status !== "updated") return result;
  return { status: "updated", loo: await service.getById(id) };
}

/**
 * Updates an existing loo, or creates it if it doesn't exist (Upsert).
 *
 * This method uses a "try update, then insert" strategy within a transaction
 * to ensure atomicity. This is preferred over `prisma.upsert` because we need
 * to handle custom audit logging logic via `updateLoo` and `insertLoo` helpers.
 *
 * @param id - The ID of the loo to upsert.
 * @param mutation - The attributes to update/set.
 * @param actor - Who the write is attributed to (contributor name and Auth0 sub).
 */
export async function upsert(
  prisma: PrismaClientInstance,
  service: WriteService,
  id: string,
  mutation: LooMutationAttributes,
  actor: WriteActor,
): Promise<LooResponse | null> {
  const dataForCreate = mapMutationToPrismaData(mutation, {
    forCreate: true,
  });
  const dataForUpdate = mapMutationToPrismaData(mutation, {
    forCreate: false,
  });

  await prisma.$transaction(async (tx) => {
    // 1. Attempt to update the existing record.
    //    The updateLoo helper handles the audit log creation.
    const updatedCount = await updateLoo({
      tx,
      id,
      data: dataForUpdate,
      mutation,
      actor,
    });

    // 2. If no rows were updated, it means the loo doesn't exist.
    //    So we insert a new record instead.
    if (updatedCount === 0) {
      await insertLoo({
        tx,
        id,
        data: dataForCreate,
        mutation,
        actor,
      });
    }
  });

  return service.getById(id);
}
