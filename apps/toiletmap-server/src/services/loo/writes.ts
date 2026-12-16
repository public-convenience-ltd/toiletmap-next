import { Prisma, type PrismaClientInstance } from "../../prisma";
import { auditToiletInsert } from "./audit-predicates";
import { matchesCreate } from "./diff";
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
 * How long after a signed-in account adds a toilet the same create from that account is taken
 * as a repeat of it (see {@link create}). It covers saving the same form again after a save
 * whose answer never arrived.
 */
export const REPEAT_CREATE_WINDOW_MINUTES = 30;

/** Candidates for a repeat are looked up this close; `matchesCreate` then decides. */
const REPEAT_CREATE_SEARCH_METRES = 1;

/**
 * The id of a toilet the account `sub` added in the last {@link REPEAT_CREATE_WINDOW_MINUTES}
 * that creating `mutation` would reproduce exactly (`matchesCreate`: the same place and every
 * field equal, compared as an edit's diff compares them), or null. Two different toilets added
 * at one spot differ in some field, so both are kept. A per-account advisory lock, held to the
 * end of the caller's transaction, makes a second identical create wait for the first to commit
 * and then find it.
 */
async function findRepeatCreate(
  tx: Prisma.TransactionClient,
  service: WriteService,
  sub: string,
  mutation: LooMutationAttributes,
): Promise<string | null> {
  const { location } = mutation;
  if (!location) return null;
  await tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`repeat-create:${sub}`}, 0))`,
  );
  // The account's creates come from the audit trail (partial index
  // record_version_updated_by_sub_ts), as the daily cap's count does.
  const candidates = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT t.id
    FROM audit.record_version rv
    JOIN public.toilets t ON t.id = rv.record ->> 'id'
    WHERE rv.record ->> 'updated_by_sub' = ${sub}
      AND rv.ts >= now() - make_interval(mins => ${REPEAT_CREATE_WINDOW_MINUTES}::int)
      AND ${auditToiletInsert}
      AND ST_DWithin(
        t.geography,
        ST_SetSRID(ST_MakePoint(${location.lng}, ${location.lat}), 4326)::geography,
        ${REPEAT_CREATE_SEARCH_METRES}
      )
    ORDER BY rv.ts DESC
  `);
  for (const { id } of candidates) {
    const existing = await service.getMutationBase(id, tx);
    if (existing && matchesCreate(mutation, existing)) return id;
  }
  return null;
}

/**
 * Creates a new loo, or, for a signed-in account repeating a create it made moments ago, returns
 * the toilet that create added (see `findRepeatCreate`). A save that succeeded but whose answer
 * was lost, or whose reload failed, leaves the form's draft in place; saving it again must not
 * add the toilet twice. Fixtures and other callers without a sub always insert.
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

  const createdId = await prisma.$transaction(async (tx) => {
    const repeatOf = actor.sub ? await findRepeatCreate(tx, service, actor.sub, mutation) : null;
    if (repeatOf) return repeatOf;
    await insertLoo({
      tx,
      id,
      data: dataForCreate,
      mutation,
      actor,
    });
    return id;
  });

  return service.getById(createdId);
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
 * Strictly updates an existing loo. It never inserts: if the loo does not exist
 * the result is `not_found`.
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
