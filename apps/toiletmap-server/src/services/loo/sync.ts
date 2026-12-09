import { Prisma } from "../../prisma";
import { compressedLooSelect, compressLooRow, isMapVisible } from "./mappers";
import type { CompressedLoo } from "./types";

/** How far the sync cursor trails the database clock. See {@link LooService.getSyncCursor}. */
export const SYNC_CURSOR_OVERLAP_SECONDS = 120;
const SYNC_CURSOR_OVERLAP = Prisma.raw(`interval '${SYNC_CURSOR_OVERLAP_SECONDS} seconds'`);

/**
 * Oldest `since` cursor `/api/loos/updates` accepts, in days. Past that the
 * caller is told to fetch `/api/loos/dump` again (ETagged and cacheable): a
 * delta that old is most of the table, computed fresh for every request.
 */
export const SYNC_CURSOR_MAX_AGE_DAYS = 30;

/**
 * How far ahead of this server's clock a `since` cursor may be, in seconds.
 * Issued cursors trail the database clock by {@link SYNC_CURSOR_OVERLAP_SECONDS},
 * so this only allows for the worker's and the database's clocks disagreeing.
 */
export const SYNC_CURSOR_FUTURE_ALLOWANCE_SECONDS = 300;

/**
 * Fingerprint of the toilets table (see {@link LooService.getDatasetVersion})
 * plus the sync cursor read with it.
 */
export type DatasetVersion = {
  /** Newest `updated_at`, epoch ms (0 for an empty table). */
  maxUpdatedAt: number;
  count: number;
  /** Sum of every `updated_at` in epoch microseconds, as a decimal string. */
  updatedAtSum: string;
  cursor: string;
};

export class MovedSync {
  /**
   * Retrieves all loos in a compressed format.
   * Optimized for bulk map rendering.
   */
  async getAllCompressed(): Promise<CompressedLoo[]> {
    const rows = await this.prisma.toilets.findMany({
      where: {
        active: true,
        geohash: { not: null },
      },
      select: compressedLooSelect,
    });

    return rows.map(compressLooRow);
  }

  /**
   * Reads the sync cursor from the database clock: `now() - 120 seconds`.
   *
   * Callers must read it *before* the query whose results it describes. Any
   * write not visible to that query commits after the cursor was read, and its
   * `updated_at` (also the database clock, see `persistence.ts`) can trail its
   * commit by at most the length of its transaction, far less than the 120s
   * overlap. So `/updates?since=<cursor>` always re-delivers it. The overlap
   * also re-delivers some rows the client already has; clients apply deltas
   * idempotently.
   */
  async getSyncCursor(): Promise<string> {
    const [row] = await this.prisma.$queryRaw<Array<{ cursor: Date }>>(
      Prisma.sql`SELECT now() - ${SYNC_CURSOR_OVERLAP} AS cursor`,
    );
    if (!row) throw new Error("Failed to read sync cursor");
    return new Date(row.cursor).toISOString();
  }

  /**
   * A cheap fingerprint of the whole toilets table, plus a sync cursor read in
   * the same statement (so before any dump query that follows).
   *
   * Every write bumps `updated_at` (deactivations included; rows are never
   * hard-deleted in normal operation). `max(updated_at)` and the row count
   * alone miss a write that leaves the maximum where it was: one to a row that
   * is not the newest, or a transaction that commits after a later-started one
   * (its `updated_at` is its start time, below the other's). So the version
   * also carries the sum of every `updated_at` in microseconds, which moves
   * whenever any single row's `updated_at` does.
   *
   * The sum is taken over intervals and converted once at the end, which costs
   * well under a millisecond extra on ~16k rows (per-row `extract` was ~2ms,
   * an md5 over ids and timestamps ~10ms). Used for the dump's ETag and
   * edge-cache key.
   */
  async getDatasetVersion(): Promise<DatasetVersion> {
    const [row] = await this.prisma.$queryRaw<
      Array<{
        cursor: Date;
        max_updated_at: Date | null;
        count: bigint | number;
        updated_at_sum: string | null;
      }>
    >(Prisma.sql`
      SELECT
        now() - ${SYNC_CURSOR_OVERLAP} AS cursor,
        max(updated_at) AS max_updated_at,
        count(*)::bigint AS count,
        (extract(epoch FROM sum(updated_at - timestamptz 'epoch')) * 1000000)::numeric(40, 0)::text
          AS updated_at_sum
      FROM toilets
    `);
    if (!row) throw new Error("Failed to read dataset version");
    return {
      maxUpdatedAt: row.max_updated_at ? new Date(row.max_updated_at).getTime() : 0,
      count: Number(row.count),
      updatedAtSum: row.updated_at_sum ?? "0",
      cursor: new Date(row.cursor).toISOString(),
    };
  }

  /**
   * Retrieves map changes since a server-issued cursor: loos now on the map
   * (`upserted`) and loos that left it, by deactivation or losing their
   * location (`deleted`).
   */
  async getUpdates(since: Date): Promise<{ upserted: CompressedLoo[]; deleted: string[] }> {
    const rows = await this.prisma.toilets.findMany({
      where: {
        updated_at: { gt: since },
      },
      select: compressedLooSelect,
    });

    const upserted: CompressedLoo[] = [];
    const deleted: string[] = [];

    for (const row of rows) {
      if (isMapVisible(row)) {
        upserted.push(compressLooRow(row));
      } else {
        deleted.push(row.id);
      }
    }

    return { upserted, deleted };
  }
}
