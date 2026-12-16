/**
 * Per-account daily caps, which limit how much of the map one account can
 * change before a moderator looks: an account may remove toilets from the
 * map, restore removed ones and move toilets (change the location of a
 * toilet that has one, by any distance) at most {@link DEFAULT_ACCOUNT_DAILY_CAP}
 * times in any {@link DAILY_CAP_WINDOW_HOURS} hours, counted together. Past
 * that, its next removal, restore or move is queued for moderation (202, `reason:
 * "daily_cap"`) instead of applied. Confirmed admins are exempt.
 *
 * Counted in the database from the audit trail by Auth0 sub
 * ({@link countRecentRemovalsRestoresAndMoves}), so the cap holds across
 * isolates and sessions. The count and the write run in one transaction under
 * a per-account advisory lock ({@link writeUnderDailyCap}), so parallel
 * requests from one account cannot all slip past the last slot.
 */
import { Prisma } from "../../prisma";
import type { Env, RequestUser } from "../../types";
import { errorForLog, logger } from "../../utils/logger";
import type { LooService } from "../loo/loo.service";

export const DEFAULT_ACCOUNT_DAILY_CAP = 100;

export const DAILY_CAP_WINDOW_HOURS = 24;

/** `ACCOUNT_DAILY_CAP` as a non-negative integer; unset or invalid gives the default. */
export const parseAccountDailyCap = (value: string | undefined): number => {
  const trimmed = value?.trim() ?? "";
  if (!/^\d+$/.test(trimmed)) {
    if (trimmed !== "") {
      logger.warn("Invalid ACCOUNT_DAILY_CAP; using the default", {
        default: DEFAULT_ACCOUNT_DAILY_CAP,
      });
    }
    return DEFAULT_ACCOUNT_DAILY_CAP;
  }
  return Number.parseInt(trimmed, 10);
};

/**
 * Result of {@link writeUnderDailyCap}: over the cap (nothing was written;
 * `cap` is the cap the account reached, for the daily-cap alert), or the
 * write's own result.
 */
export type DailyCapResult<T> = { overCap: true; cap: number } | { overCap: false; result: T };

/** The daily-cap lock or count failed (not the guarded write). */
class DailyCapCountError extends Error {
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
 * `windowHours` (database clock). Counted from the audit trail: UPDATEs of
 * toilets whose new row carries this sub in `updated_by_sub` and that took
 * the toilet off the map (`active` true to false), put it back (`active` to
 * true from anything else, as a restore accepts) or changed the location of
 * a toilet that had one. This includes the account's queued changes that a
 * moderator approved (approval records the submitter's sub). Uses the
 * partial index record_version_updated_by_sub_ts.
 */
const countRecentRemovalsRestoresAndMoves = async (
  tx: Prisma.TransactionClient,
  sub: string,
  windowHours: number,
): Promise<number> => {
  const [row] = await tx.$queryRaw<Array<{ count: number }>>(Prisma.sql`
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
};

/**
 * Runs `write` (a removal, restore or move by a caller who may write
 * directly) only while their account is under its daily cap. Confirmed
 * admins (`admin`) are exempt, and their write runs on its own.
 *
 * Otherwise one transaction takes a transaction-scoped advisory lock keyed on
 * the account, counts its recent removals, restores and moves and, when the
 * count is below `ACCOUNT_DAILY_CAP`, runs `write` in that same transaction.
 * A second request from the account waits for the lock, and its count (a
 * fresh snapshot under READ COMMITTED) includes the first one's audit row.
 *
 * `{ overCap: true }` means nothing was written and the change must be
 * queued. When the lock or count fails, the change is queued too (logged): in
 * doubt, a moderator decides. An error from `write` itself is rethrown.
 */
export const writeUnderDailyCap = async <T>(
  {
    user,
    env,
    looService,
  }: {
    user: RequestUser | null | undefined;
    env: Pick<Env, "ACCOUNT_DAILY_CAP">;
    looService: Pick<LooService, "transaction">;
  },
  admin: boolean,
  write: (tx?: Prisma.TransactionClient) => Promise<T>,
): Promise<DailyCapResult<T>> => {
  if (!user || admin) return { overCap: false, result: await write() };

  const { sub } = user;
  const cap = parseAccountDailyCap(env.ACCOUNT_DAILY_CAP);
  try {
    return await looService.transaction(async (tx) => {
      let count: number;
      try {
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`daily-cap:${sub}`}, 0))`,
        );
        count = await countRecentRemovalsRestoresAndMoves(tx, sub, DAILY_CAP_WINDOW_HOURS);
      } catch (error) {
        throw new DailyCapCountError(error);
      }
      if (count >= cap) return { overCap: true, cap } as const;
      return { overCap: false, result: await write(tx) } as const;
    });
  } catch (error) {
    if (!(error instanceof DailyCapCountError)) throw error;
    // The count query's own error: this error's message repeats the query error's message,
    // which can quote the query's arguments (the account's sub).
    logger.error("Could not count the account's recent removals and moves; queueing", {
      error: errorForLog(error.cause),
    });
    return { overCap: true, cap };
  }
};
