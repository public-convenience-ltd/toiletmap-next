import { Prisma, type PrismaClientInstance } from "../../prisma";
import type { LooService } from "./loo.service";
import type { DbClient } from "./reads";

/** The service calls {@link runUnderDailyCap} makes. */
type DailyCapService = Pick<LooService, "countRecentRemovalsAndMoves">;

/** Result of {@link runUnderDailyCap}. */
export type DailyCapResult<T> = { overCap: true } | { overCap: false; result: T };

/** The daily-cap lock or count failed (not the guarded write). */
export class DailyCapCountError extends Error {
  constructor(cause: unknown) {
    super(
      `Could not count the account's recent removals and moves: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
      { cause },
    );
    this.name = "DailyCapCountError";
  }
}

/**
 * How many removals, restores and moves the account `sub` made in the last
 * `windowHours` (database clock), for the per-account daily cap. Counted
 * from the audit trail: UPDATEs of toilets whose new row carries this sub
 * in `updated_by_sub` and that took the toilet off the map (`active` true
 * to false), put it back (`active` to true from anything else, as a restore
 * accepts) or changed the location of a toilet that had one. This
 * includes the account's queued changes that a moderator approved (approval
 * records the submitter's sub). Uses the partial index
 * record_version_updated_by_sub_ts. Writes that must stay under the cap use
 * {@link runUnderDailyCap}, which counts and writes under one lock.
 */
export async function countRecentRemovalsAndMoves(
  db: DbClient,
  sub: string,
  windowHours: number,
): Promise<number> {
  const [row] = await db.$queryRaw<Array<{ count: number }>>(Prisma.sql`
      SELECT count(*)::int AS count
      FROM audit.record_version rv
      WHERE rv.record ->> 'updated_by_sub' = ${sub}
        AND rv.ts >= now() - make_interval(hours => ${windowHours}::int)
        AND rv.op = 'UPDATE'
        AND rv.table_name = 'toilets'
        AND (
          (rv.old_record ->> 'active' = 'true' AND rv.record ->> 'active' = 'false')
          OR (
            rv.old_record ->> 'active' IS DISTINCT FROM 'true'
            AND rv.record ->> 'active' = 'true'
          )
          OR (
            jsonb_typeof(rv.old_record -> 'location') = 'object'
            AND rv.record -> 'location' IS DISTINCT FROM rv.old_record -> 'location'
          )
        )
    `);
  return row?.count ?? 0;
}

/**
 * Runs `write` only while the account `sub` is under its daily cap of
 * removals, restores and moves, so that concurrent requests cannot all pass the
 * check: one transaction takes a transaction-scoped advisory lock keyed on
 * the account, counts its recent removals and moves
 * ({@link countRecentRemovalsAndMoves}) and, when the count is below `cap`,
 * runs `write` in that same transaction. A second request from the account
 * waits for the lock, and its count (a fresh snapshot under READ
 * COMMITTED) includes the first one's audit row. At the cap nothing is
 * written and the result is `{ overCap: true }`.
 *
 * A failure to lock or count throws {@link DailyCapCountError}, so the
 * caller can tell it from a failure of the write itself.
 */
export function runUnderDailyCap<T>(
  prisma: PrismaClientInstance,
  service: DailyCapService,
  sub: string,
  windowHours: number,
  cap: number,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<DailyCapResult<T>> {
  return prisma.$transaction(async (tx) => {
    let count: number;
    try {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`daily-cap:${sub}`}, 0))`,
      );
      count = await service.countRecentRemovalsAndMoves(sub, windowHours, tx);
    } catch (error) {
      throw new DailyCapCountError(error);
    }
    if (count >= cap) return { overCap: true } as const;
    return { overCap: false, result: await write(tx) } as const;
  });
}

/**
 * How many toilets were taken off the map (`active` true to false) in the
 * last `windowHours`, by anyone (this app or the legacy one), for the
 * removal alert. The `ts` range uses the BRIN index on record_version.
 */
export async function countRecentRemovals(
  prisma: PrismaClientInstance,
  windowHours: number,
): Promise<number> {
  const [row] = await prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
      SELECT count(*)::int AS count
      FROM audit.record_version rv
      WHERE rv.ts >= now() - make_interval(hours => ${windowHours}::int)
        AND rv.op = 'UPDATE'
        AND rv.table_name = 'toilets'
        AND rv.old_record ->> 'active' = 'true'
        AND rv.record ->> 'active' = 'false'
    `);
  return row?.count ?? 0;
}
