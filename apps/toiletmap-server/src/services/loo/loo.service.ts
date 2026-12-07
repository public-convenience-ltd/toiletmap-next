import { MAX_SEARCH_LIMIT, MIN_SEARCH_LIMIT, RECENT_WINDOW_DAYS } from "../../common/constants";
import { Prisma, type PrismaClientInstance } from "../../prisma";
import { isStaleBase, type LooDiffBase } from "./diff";
import { isLegacyLocationSnapshot } from "./legacy-location-report";
import {
  areaSelection,
  buildAreaFromJoin,
  compressedLooSelect,
  compressLooRow,
  isMapVisible,
  mapAuditRecordToReport,
  mapLoo,
  mapNearbyLoo,
  rawLooToToilets,
  UNNAMED_CONTRIBUTOR_LABEL,
} from "./mappers";
import { mapMutationToPrismaData } from "./mutation";
import { insertLoo, setWriteActorSub, updateLoo, type WriteActor } from "./persistence";
import {
  buildAuditHistoryQuery,
  buildProximityQuery,
  buildSearchQueries,
  buildSelectByIdsQuery,
  createSearchWhereBuilder,
  type ProximityOptions,
} from "./sql";
import { type DatasetStatistics, getDatasetStatistics } from "./statistics";
import type {
  CompressedLoo,
  LooMetricsResponse,
  LooMutationAttributes,
  LooResponse,
  LooSearchParams,
  NearbyLooResponse,
  RemovalCategory,
  ReportResponse,
  ReportSummaryResponse,
} from "./types";
import {
  type RawLooRow,
  RawLooRowSchema,
  type RawNearbyLooRow,
  RawNearbyLooRowSchema,
} from "./types";

type DbClient = PrismaClientInstance | Prisma.TransactionClient;

/** Result of {@link LooService.runUnderDailyCap}. */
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
 * The columns the public dataset export may publish, in the legacy export's
 * order. An allowlist on purpose: see {@link LooService.getAllForExport}.
 */
const exportSourceSelect = {
  id: true,
  created_at: true,
  accessible: true,
  active: true,
  attended: true,
  automatic: true,
  baby_change: true,
  men: true,
  name: true,
  no_payment: true,
  notes: true,
  payment_details: true,
  radar: true,
  women: true,
  updated_at: true,
  urinal_only: true,
  all_gender: true,
  children: true,
  geohash: true,
  verified_at: true,
  area_id: true,
  opening_times: true,
  location: true,
  areas: { select: { name: true, id: true } },
} as const satisfies Prisma.toiletsSelect;

/** One row of {@link LooService.getAllForExport}. */
export type ExportSourceRow = Prisma.toiletsGetPayload<{ select: typeof exportSourceSelect }>;

/** An `audit.record_version` row as `$queryRaw` returns it: int8 as bigint, jsonb parsed. */
type AuditRow = Parameters<typeof mapAuditRecordToReport>[0];

/** The Auth0 sub an audit snapshot records for its write, if any. */
const recordedSub = (record: unknown): string | null => {
  if (typeof record !== "object" || record === null) return null;
  const sub = (record as { updated_by_sub?: unknown }).updated_by_sub;
  return typeof sub === "string" && sub !== "" ? sub : null;
};

/** How far the sync cursor trails the database clock. See {@link LooService.getSyncCursor}. */
const SYNC_CURSOR_OVERLAP_SECONDS = 120;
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

/** Parameters for {@link LooService.searchLegacy} (legacy GraphQL `loos`). */
export type LegacyLooSearchParams = {
  active?: boolean | null;
  noPayment?: boolean | null;
  nameContains?: string;
  areaName?: string;
  updatedFrom?: Date;
  updatedTo?: Date;
  order: "asc" | "desc";
  limit: number;
  offset: number;
};

/** A loo as read for mutation purposes: the public response plus its raw `areaId`. */
export type LooMutationBase = LooDiffBase & { areaId: string | null };

/** What a caller asks for when reporting a loo as gone (`POST /loos/:id/report`). */
export type RemovalInput = {
  reason: RemovalCategory;
  details?: string;
  duplicateOf?: string;
};

/** Options shared by report/restore. */
export type StateChangeOptions = {
  /** The `updatedAt` the caller loaded; a mismatch is a `conflict`. */
  baseUpdatedAt?: string | Date | null;
  /** Run inside a caller-owned transaction (moderator approval). */
  tx?: Prisma.TransactionClient;
};

/**
 * Outcome of checking whether a report/restore may proceed. Everything except
 * `ok` is a refusal the route maps to an HTTP status.
 */
export type StateChangeCheck =
  | { status: "ok"; base: LooMutationBase }
  | { status: "not_found" }
  | { status: "already_removed"; current: LooResponse }
  | { status: "not_removed"; current: LooResponse }
  | { status: "conflict"; current: LooResponse }
  | { status: "invalid_duplicate"; message: string };

export type StateChangeResult =
  | { status: "updated"; loo: LooResponse }
  | Exclude<StateChangeCheck, { status: "ok" }>;

export type VerifyResult =
  | { status: "verified"; verifiedAt: string }
  | { status: "not_found" }
  | { status: "removed" };

/** Written to `removal_reason` when a report has no free-text details. */
export const DEFAULT_REMOVAL_REASONS: Record<RemovalCategory, string> = {
  permanently_closed: "Reported as permanently closed.",
  does_not_exist: "Reported as not existing at this location.",
  not_public: "Reported as not open to the public.",
  duplicate: "Reported as a duplicate of another toilet.",
  other: "Reported as no longer available.",
};

/** A loo counts as removed unless it is explicitly active (null is off the map too). */
const isRemoved = (loo: { active: boolean | null }) => loo.active !== true;

/**
 * Whether `value` uses only the geohash alphabet (lowercase base32 without a,
 * i, l and o). Stored geohashes never contain anything else, so any other
 * prefix (including the LIKE wildcards `%` and `_`, or `\`) matches nothing:
 * the geohash lookups return [] for it instead of passing it to the
 * `startsWith` (LIKE) match. The REST route validates this too; the legacy
 * GraphQL resolvers rely on this check.
 */
export const isGeohashPrefix = (value: string): boolean =>
  /^[0-9bcdefghjkmnpqrstuvwxyz]*$/.test(value);

const stripAreaId = ({ areaId: _areaId, ...loo }: LooMutationBase): LooResponse => loo;

/** Bounded retries when a concurrent write lands between our read and our update. */
const MAX_STATE_CHANGE_ATTEMPTS = 3;

export type UpdateExistingResult =
  | { status: "updated"; loo: LooResponse | null }
  | { status: "not_found" }
  | { status: "conflict" };

/**
 * Service for managing Loo (toilet) data.
 *
 * Handles all interactions with the database for loos, including:
 * - Reading loos by ID, proximity, or search criteria.
 * - Writing loos (create, update/upsert) with audit logging.
 * - Retrieving audit history (reports).
 *
 * This service delegates complex SQL generation to `sql.ts` and
 * data mapping to `mappers.ts` to keep the core logic clean.
 */
export class LooService {
  constructor(private readonly prisma: PrismaClientInstance) {}

  // ===========================================================================
  // READ OPERATIONS
  // ===========================================================================

  /**
   * Retrieves a single loo by its ID.
   * Returns null if the loo does not exist.
   */
  async getById(id: string): Promise<LooResponse | null> {
    const row = await this.prisma.toilets.findUnique({
      where: { id },
      include: { areas: areaSelection },
    });

    return row ? mapLoo(row) : null;
  }

  /**
   * Area ids for the review queue, which the public response omits: the area each toilet is in
   * now (by toilet id), and the names of the given areas (by area id). Two small reads, and
   * none for empty lists.
   */
  async getAreaContext(
    looIds: string[],
    areaIds: string[],
  ): Promise<{ looAreas: Map<string, string | null>; areaNames: Map<string, string | null> }> {
    const [loos, areas] = await Promise.all([
      looIds.length
        ? this.prisma.toilets.findMany({
            where: { id: { in: looIds } },
            select: { id: true, area_id: true },
          })
        : [],
      areaIds.length
        ? this.prisma.areas.findMany({
            where: { id: { in: areaIds } },
            select: { id: true, name: true },
          })
        : [],
    ]);
    return {
      looAreas: new Map(loos.map((loo) => [loo.id, loo.area_id ?? null])),
      areaNames: new Map(areas.map((area) => [area.id, area.name ?? null])),
    };
  }

  /**
   * Reads a loo for use as the comparison base of a mutation. Includes the raw
   * `areaId`, which the public response omits. Pass a transaction client to
   * read within it.
   */
  async getMutationBase(id: string, db: DbClient = this.prisma): Promise<LooMutationBase | null> {
    const row = await db.toilets.findUnique({
      where: { id },
      include: { areas: areaSelection },
    });
    if (!row) return null;
    return { ...mapLoo(row), areaId: row.area_id ?? null };
  }

  /**
   * Retrieves multiple loos by their IDs.
   * The order of the returned loos matches the order of the input IDs.
   */
  async getByIds(ids: string[]): Promise<LooResponse[]> {
    if (!ids.length) return [];

    const query = buildSelectByIdsQuery(ids);
    const rows = (await this.prisma.$queryRaw<RawLooRow[]>(query)) ?? [];

    return rows.map((loo: RawLooRow) => {
      const validated = RawLooRowSchema.parse(loo);
      return mapLoo({
        ...rawLooToToilets(validated),
        areas: buildAreaFromJoin(validated.area_name, validated.area_type),
        contributors_count: validated.contributors_count,
      });
    });
  }

  /**
   * Searches for loos based on various criteria (text search, filters, etc.).
   * Supports pagination.
   */
  async search(params: LooSearchParams): Promise<{ data: LooResponse[]; total: number }> {
    const limit = Math.max(MIN_SEARCH_LIMIT, Math.min(params.limit, MAX_SEARCH_LIMIT));
    const page = Math.max(1, params.page);
    const offset = (page - 1) * limit;

    const { dataQuery, countQuery } = buildSearchQueries({
      params,
      limit,
      offset,
    });

    const rows = (await this.prisma.$queryRaw<RawLooRow[]>(dataQuery)) ?? [];

    const countRows =
      (await this.prisma.$queryRaw<Array<{ count: bigint | number | string }>>(countQuery)) ?? [];

    const total =
      countRows.length > 0 && countRows[0]?.count !== undefined ? Number(countRows[0].count) : 0;

    const data = rows.map((loo: RawLooRow) => {
      const validated = RawLooRowSchema.parse(loo);
      return mapLoo({
        ...rawLooToToilets(validated),
        areas: buildAreaFromJoin(validated.area_name, validated.area_type),
        contributors_count: validated.contributors_count,
      });
    });

    return { data, total };
  }

  /**
   * Public headline and per-area counts for the website's explorer page (see
   * statistics.ts). Aggregates only.
   */
  getStatistics(): Promise<DatasetStatistics> {
    return getDatasetStatistics(this.prisma);
  }

  /**
   * Computes aggregate insights for search filters to support admin dashboards.
   */
  async getSearchMetrics(
    params: LooSearchParams,
    options: { recentWindowDays?: number } = {},
  ): Promise<LooMetricsResponse> {
    const recentWindowDays = options.recentWindowDays ?? RECENT_WINDOW_DAYS;
    const recentThreshold = new Date(Date.now() - recentWindowDays * 24 * 60 * 60 * 1000);
    const buildWhere = createSearchWhereBuilder(params);
    const fromClause = Prisma.sql`
      FROM toilets loo
      LEFT JOIN areas area ON area.id = loo.area_id
    `;

    const countQuery = (extra?: Prisma.Sql) => Prisma.sql`
      SELECT COUNT(*)::bigint AS count
      ${fromClause}
      ${buildWhere(extra)}
    `;

    const areaQuery = Prisma.sql`
      SELECT
        loo.area_id,
        area.name AS area_name,
        COUNT(*)::bigint AS count
      ${fromClause}
      ${buildWhere()}
      GROUP BY loo.area_id, area.name
      ORDER BY count DESC
      LIMIT 5
    `;

    const [
      totalRows,
      activeRows,
      verifiedRows,
      accessibleRows,
      babyChangeRows,
      radarRows,
      freeRows,
      recentRows,
      areaRows,
    ] = await this.prisma.$transaction([
      this.prisma.$queryRaw<Array<{ count: bigint | number | string }>>(countQuery()),
      this.prisma.$queryRaw<Array<{ count: bigint | number | string }>>(
        countQuery(Prisma.sql`loo.active = TRUE`),
      ),
      this.prisma.$queryRaw<Array<{ count: bigint | number | string }>>(
        countQuery(Prisma.sql`loo.verified_at IS NOT NULL`),
      ),
      this.prisma.$queryRaw<Array<{ count: bigint | number | string }>>(
        countQuery(Prisma.sql`loo.accessible = TRUE`),
      ),
      this.prisma.$queryRaw<Array<{ count: bigint | number | string }>>(
        countQuery(Prisma.sql`loo.baby_change = TRUE`),
      ),
      this.prisma.$queryRaw<Array<{ count: bigint | number | string }>>(
        countQuery(Prisma.sql`loo.radar = TRUE`),
      ),
      this.prisma.$queryRaw<Array<{ count: bigint | number | string }>>(
        countQuery(Prisma.sql`loo.no_payment = TRUE`),
      ),
      this.prisma.$queryRaw<Array<{ count: bigint | number | string }>>(
        countQuery(Prisma.sql`loo.updated_at >= ${recentThreshold}`),
      ),
      this.prisma.$queryRaw<
        Array<{
          area_id: string | null;
          area_name: string | null;
          count: bigint | number | string;
        }>
      >(areaQuery),
    ]);

    const toNumber = (rows?: Array<{ count: bigint | number | string }> | null) => {
      const list = rows ?? [];
      const raw = list[0]?.count ?? 0;
      return typeof raw === "bigint" ? Number(raw) : Number(raw ?? 0);
    };

    const parseAreaCount = (row: {
      area_id: string | null;
      area_name: string | null;
      count: bigint | number | string;
    }) => ({
      areaId: row.area_id,
      name: row.area_name ?? (row.area_id ? "Unknown area" : "Unassigned area"),
      count: typeof row.count === "bigint" ? Number(row.count) : Number(row.count ?? 0),
    });

    return {
      recentWindowDays,
      totals: {
        filtered: toNumber(totalRows),
        active: toNumber(activeRows),
        verified: toNumber(verifiedRows),
        accessible: toNumber(accessibleRows),
        babyChange: toNumber(babyChangeRows),
        radar: toNumber(radarRows),
        freeAccess: toNumber(freeRows),
        recent: toNumber(recentRows),
      },
      areas: (areaRows ?? []).map(parseAreaCount),
    };
  }

  /**
   * Finds loos whose geohash starts with the given string.
   * Useful for map-based tiling or broad area searches.
   */
  async getWithinGeohash(geohash: string, active?: boolean | null): Promise<LooResponse[]> {
    if (!isGeohashPrefix(geohash)) return [];
    const where = {
      geohash: { startsWith: geohash },
      ...(typeof active === "boolean" ? { active: { equals: active } } : {}),
    } as const;

    const rows = await this.prisma.toilets.findMany({
      where,
      include: { areas: areaSelection },
    });
    return rows.map(mapLoo);
  }

  /**
   * Finds loos whose geohash starts with the given string and returns a compressed format.
   * Optimized for map rendering.
   */
  async getWithinGeohashCompressed(
    geohash: string,
    active?: boolean | null,
  ): Promise<CompressedLoo[]> {
    if (!isGeohashPrefix(geohash)) return [];
    const where = {
      geohash: { startsWith: geohash },
      ...(typeof active === "boolean" ? { active: { equals: active } } : {}),
    } as const;

    const rows = await this.prisma.toilets.findMany({
      where,
      select: compressedLooSelect,
    });

    return rows.map(compressLooRow);
  }

  /**
   * Finds loos whose geohash starts with the given string and returns a summary format.
   * Includes more details than compressed but less than full.
   */
  async getWithinGeohashSummary(geohash: string, active?: boolean | null): Promise<LooResponse[]> {
    if (!isGeohashPrefix(geohash)) return [];
    const where = {
      geohash: { startsWith: geohash },
      ...(typeof active === "boolean" ? { active: { equals: active } } : {}),
    } as const;

    const rows = await this.prisma.toilets.findMany({
      where,
      include: { areas: areaSelection },
    });
    // For now, we map to full LooResponse but we could optimize this to return a subset
    // if we defined a specific LooSummary type. Given the user's request for "most useful info",
    // returning the standard LooResponse (which is already somewhat summarized compared to raw DB)
    // is a good starting point.
    return rows.map(mapLoo);
  }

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
   * Retrieves all active loos with full details.
   * WARNING: This is a heavy operation.
   */
  async getAll(): Promise<LooResponse[]> {
    const rows = await this.prisma.toilets.findMany({
      where: {
        active: true,
        geohash: { not: null },
      },
      include: { areas: areaSelection },
    });

    return rows.map(mapLoo);
  }

  /**
   * Every active loo as a raw `toilets` row, for the public dataset export
   * (`services/export`). Ordered by id.
   *
   * Unlike {@link getAll}, this keeps the database column names and values
   * the legacy export published (`area_id`, the GeoJSON `location`, the raw
   * `opening_times`, the area's `id`), and does not drop loos without a
   * location. Columns are an allowlist: `contributors`, `removal_reason` and
   * any column added later stay out unless they are added here.
   *
   * Read in pages of `batchSize` by id (as legacy did, 4000 at a time), so the
   * driver never holds the whole result set in its buffers at once.
   */
  async getAllForExport({
    batchSize = 4000,
  }: {
    batchSize?: number;
  } = {}): Promise<ExportSourceRow[]> {
    const rows: ExportSourceRow[] = [];
    let afterId: string | undefined;
    for (;;) {
      const page = await this.prisma.toilets.findMany({
        where: afterId === undefined ? { active: true } : { active: true, id: { gt: afterId } },
        select: exportSourceSelect,
        orderBy: { id: "asc" },
        take: batchSize,
      });
      for (const row of page) rows.push(row);
      const last = page.at(-1);
      if (page.length < batchSize || !last) return rows;
      afterId = last.id;
    }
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

  /**
   * Finds loos within a specified radius (in meters) of a coordinate, nearest
   * first. Active loos only unless `options.includeInactive`; `options.excludeId`
   * leaves one loo out. Uses PostGIS spherical distance calculation.
   */
  async getByProximity(
    lat: number,
    lng: number,
    radius: number,
    options: ProximityOptions = {},
  ): Promise<NearbyLooResponse[]> {
    const query = buildProximityQuery(lat, lng, radius, options);
    const loos = (await this.prisma.$queryRaw<RawNearbyLooRow[]>(query)) ?? [];

    return loos.map((loo: RawNearbyLooRow) => {
      const validated = RawNearbyLooRowSchema.parse(loo);
      return mapNearbyLoo({
        ...rawLooToToilets(validated),
        areas: buildAreaFromJoin(validated.area_name, validated.area_type),
        contributors_count: validated.contributors_count,
        distance: validated.distance,
      });
    });
  }

  /**
   * Retrieves the audit history (reports) for a specific loo.
   *
   * @param id - The ID of the loo.
   * @param options.hydrate - If true, fully hydrates the report with diffs.
   *                          If false, returns a summary.
   */
  async getReports(
    id: string,
    options: { hydrate?: boolean; includeContributors?: boolean } = {},
  ): Promise<ReportResponse[] | ReportSummaryResponse[]> {
    const { hydrate = false, includeContributors = false } = options;
    const reportRecords = await this.prisma.$queryRaw<AuditRow[]>(
      buildAuditHistoryQuery(id, { oldRecord: true }),
    );

    // Legacy system location rows are not user-contributed: the legacy app
    // records each location change as a separate row (see
    // isLegacyLocationSnapshot for the exact marker).
    const mapped = reportRecords
      .filter((entry: { record: unknown }) => !isLegacyLocationSnapshot(entry.record))
      .map((entry: Parameters<typeof mapAuditRecordToReport>[0]) => mapAuditRecordToReport(entry));

    const sortedReports = [...mapped].sort((a, b) => {
      const timeA = Date.parse(a.createdAt);
      const timeB = Date.parse(b.createdAt);

      if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && timeA !== timeB) {
        return timeA - timeB;
      }

      return a.id.localeCompare(b.id);
    });

    // A signed-in user with no nickname or name is credited under their Auth0
    // sub (extractContributor falls back to it). The sub is private, so even
    // an admin sees a label in its place, as on /admin/pending. Every snapshot
    // records the sub of its write (`updated_by_sub`), so a contributor name
    // equal to any of them is a sub.
    const subs = new Set(reportRecords.map((entry) => recordedSub(entry.record)));
    const sanitizedReports = includeContributors
      ? sortedReports.map((report) =>
          report.contributor && subs.has(report.contributor)
            ? { ...report, contributor: UNNAMED_CONTRIBUTOR_LABEL }
            : report,
        )
      : sortedReports.map((report) => ({ ...report, contributor: null }));

    if (hydrate) return sanitizedReports;

    return sanitizedReports.map(({ id: reportId, contributor, createdAt, diff }) => ({
      id: reportId,
      contributor,
      createdAt,
      diff,
    }));
  }

  /**
   * Every audit snapshot recorded for a loo, unfiltered and unmapped, in
   * recording order: the record_version id plus the toilets row as stored
   * (timestamps stay the Postgres JSON strings). For the legacy GraphQL
   * `reportsForLoo` adapter, which must reproduce the old mapping, including
   * the system location rows that {@link getReports} leaves out.
   */
  async getAuditSnapshots(id: string): Promise<Array<{ id: string; record: unknown }>> {
    const rows = await this.prisma.$queryRaw<Pick<AuditRow, "id" | "record">[]>(
      buildAuditHistoryQuery(id),
    );
    return rows.map((row) => ({ id: row.id.toString(), record: row.record }));
  }

  /**
   * How many removals and moves the account `sub` made in the last
   * `windowHours` (database clock), for the per-account daily cap. Counted
   * from the audit trail: UPDATEs of toilets whose new row carries this sub
   * in `updated_by_sub` and that either took the toilet off the map (`active`
   * true to false) or changed the location of a toilet that had one. This
   * includes the account's queued changes that a moderator approved (approval
   * records the submitter's sub). Uses the partial index
   * record_version_updated_by_sub_ts. Writes that must stay under the cap use
   * {@link runUnderDailyCap}, which counts and writes under one lock.
   */
  async countRecentRemovalsAndMoves(
    sub: string,
    windowHours: number,
    db: DbClient = this.prisma,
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
            jsonb_typeof(rv.old_record -> 'location') = 'object'
            AND rv.record -> 'location' IS DISTINCT FROM rv.old_record -> 'location'
          )
        )
    `);
    return row?.count ?? 0;
  }

  /**
   * Runs `write` only while the account `sub` is under its daily cap of
   * removals and moves, so that concurrent requests cannot all pass the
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
  runUnderDailyCap<T>(
    sub: string,
    windowHours: number,
    cap: number,
    write: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<DailyCapResult<T>> {
    return this.prisma.$transaction(async (tx) => {
      let count: number;
      try {
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`daily-cap:${sub}`}, 0))`,
        );
        count = await this.countRecentRemovalsAndMoves(sub, windowHours, tx);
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
  async countRecentRemovals(windowHours: number): Promise<number> {
    const [row] = await this.prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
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

  /**
   * Search with the legacy GraphQL `loos` semantics, which differ from
   * {@link search}: `nameContains` matches the name only (case-insensitive),
   * `areaName` is an exact match, the date bounds apply to `updated_at`, and
   * `null` for `active`/`noPayment` means "IS NULL" (undefined means no
   * filter). Ordered by `updated_at`, then id so pages are stable.
   */
  async searchLegacy(
    params: LegacyLooSearchParams,
  ): Promise<{ data: LooResponse[]; total: number }> {
    const where: Prisma.toiletsWhereInput = {};
    if (params.active !== undefined) where.active = params.active;
    if (params.noPayment !== undefined) where.no_payment = params.noPayment;
    if (params.nameContains) {
      where.name = { contains: params.nameContains, mode: "insensitive" };
    }
    if (params.updatedFrom || params.updatedTo) {
      where.updated_at = {
        ...(params.updatedFrom ? { gte: params.updatedFrom } : {}),
        ...(params.updatedTo ? { lte: params.updatedTo } : {}),
      };
    }
    if (params.areaName) where.areas = { is: { name: { equals: params.areaName } } };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.toilets.count({ where }),
      this.prisma.toilets.findMany({
        where,
        include: { areas: areaSelection },
        orderBy: [{ updated_at: params.order }, { id: "asc" }],
        skip: params.offset,
        take: params.limit,
      }),
    ]);

    return { data: rows.map(mapLoo), total };
  }

  // ===========================================================================
  // WRITE OPERATIONS
  // ===========================================================================

  /**
   * Creates a new loo.
   *
   * @param id - The ID for the new loo.
   * @param mutation - The attributes to set on the loo.
   * @param actor - Who the write is attributed to (contributor name and Auth0 sub).
   */
  async create(
    id: string,
    mutation: LooMutationAttributes,
    actor: WriteActor,
  ): Promise<LooResponse | null> {
    const dataForCreate = mapMutationToPrismaData(mutation, {
      forCreate: true,
    });

    await this.prisma.$transaction(async (tx) => {
      await insertLoo({
        tx,
        id,
        data: dataForCreate,
        mutation,
        actor,
      });
    });

    return this.getById(id);
  }

  /**
   * Inserts a new loo inside a caller-owned transaction. The caller is
   * responsible for reloading the record after the transaction commits.
   */
  async createInTransaction(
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
  async updateExisting(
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
      const base = await this.getMutationBase(id, outerTx);
      if (!base) return { status: "updated", loo: null };
      const { areaId: _areaId, ...loo } = base;
      return { status: "updated", loo };
    }

    const result = await this.prisma.$transaction(run);
    if (result.status !== "updated") return result;
    return { status: "updated", loo: await this.getById(id) };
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
  async upsert(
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

    await this.prisma.$transaction(async (tx) => {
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

    return this.getById(id);
  }
  // ===========================================================================
  // REPORT / RESTORE / VERIFY
  // ===========================================================================

  /**
   * Checks that `id` can be reported as gone: it exists, is still on the map,
   * matches `baseUpdatedAt`, and any `duplicateOf` names a different, active
   * loo. Writes nothing; untrusted callers run this before queueing.
   */
  async checkReport(
    id: string,
    input: RemovalInput,
    { baseUpdatedAt, tx }: StateChangeOptions = {},
  ): Promise<StateChangeCheck> {
    const db: DbClient = tx ?? this.prisma;
    const base = await this.getMutationBase(id, db);
    if (!base) return { status: "not_found" };
    if (isRemoved(base)) return { status: "already_removed", current: stripAreaId(base) };
    if (isStaleBase(baseUpdatedAt, base.updatedAt)) {
      return { status: "conflict", current: stripAreaId(base) };
    }

    if (input.duplicateOf !== undefined) {
      if (input.duplicateOf === id) {
        return { status: "invalid_duplicate", message: "A toilet cannot duplicate itself" };
      }
      const target = await db.toilets.findUnique({
        where: { id: input.duplicateOf },
        select: { active: true },
      });
      if (!target) {
        return { status: "invalid_duplicate", message: "The duplicate toilet does not exist" };
      }
      if (isRemoved(target)) {
        return {
          status: "invalid_duplicate",
          message: "The duplicate toilet has been removed; choose one that is still on the map",
        };
      }
    }

    return { status: "ok", base };
  }

  /**
   * Removes a loo from the map with a category and reason (trusted callers
   * and moderator approval). A strict, version-guarded update: it never
   * inserts, and a concurrent edit is either retried (no `baseUpdatedAt`) or
   * reported as a conflict.
   */
  report(
    id: string,
    input: RemovalInput,
    actor: WriteActor,
    options: StateChangeOptions = {},
  ): Promise<StateChangeResult> {
    const mutation: LooMutationAttributes = {
      active: false,
      removalCategory: input.reason,
      removalReason: input.details ?? DEFAULT_REMOVAL_REASONS[input.reason],
      duplicateOf: input.reason === "duplicate" ? (input.duplicateOf ?? null) : null,
    };
    return this.applyStateChange(
      id,
      // Lock the duplicate target too, so it cannot be removed (for example
      // as a duplicate of this loo) between the check and the write.
      input.duplicateOf !== undefined && input.duplicateOf !== id ? input.duplicateOf : null,
      (tx) => this.checkReport(id, input, { ...options, tx }),
      mutation,
      actor,
      options,
    );
  }

  /** Checks that `id` can be restored: it exists, is removed, and matches `baseUpdatedAt`. */
  async checkRestore(
    id: string,
    { baseUpdatedAt, tx }: StateChangeOptions = {},
  ): Promise<StateChangeCheck> {
    const base = await this.getMutationBase(id, tx ?? this.prisma);
    if (!base) return { status: "not_found" };
    if (!isRemoved(base)) return { status: "not_removed", current: stripAreaId(base) };
    if (isStaleBase(baseUpdatedAt, base.updatedAt)) {
      return { status: "conflict", current: stripAreaId(base) };
    }
    return { status: "ok", base };
  }

  /**
   * Puts a removed loo back on the map and clears its removal category,
   * reason and duplicate link. The previous values stay in the audit trail.
   */
  restore(
    id: string,
    actor: WriteActor,
    options: StateChangeOptions = {},
  ): Promise<StateChangeResult> {
    const mutation: LooMutationAttributes = {
      active: true,
      removalCategory: null,
      removalReason: null,
      duplicateOf: null,
    };
    return this.applyStateChange(
      id,
      null,
      (tx) => this.checkRestore(id, { ...options, tx }),
      mutation,
      actor,
      options,
    );
  }

  /**
   * Locks the reported row (`FOR UPDATE`) and, when given, the row it
   * depends on (`FOR SHARE`, e.g. a duplicate target), in ascending id order
   * so two state changes naming each other wait rather than deadlock.
   */
  private async lockForStateChange(
    tx: Prisma.TransactionClient,
    id: string,
    dependsOn: string | null,
  ): Promise<void> {
    const locks = [
      { lockId: id, sql: Prisma.sql`SELECT id FROM toilets WHERE id = ${id} FOR UPDATE` },
      ...(dependsOn
        ? [
            {
              lockId: dependsOn,
              sql: Prisma.sql`SELECT id FROM toilets WHERE id = ${dependsOn} FOR SHARE`,
            },
          ]
        : []),
    ].sort((a, b) => (a.lockId < b.lockId ? -1 : a.lockId > b.lockId ? 1 : 0));
    for (const lock of locks) {
      await tx.$queryRaw(lock.sql);
    }
  }

  /**
   * Runs `check` and the write in one transaction (the caller's, or a new
   * one) after locking the row and `dependsOn`, so what the check saw still
   * holds when the update commits.
   */
  private async applyStateChange(
    id: string,
    dependsOn: string | null,
    check: (tx: Prisma.TransactionClient) => Promise<StateChangeCheck>,
    mutation: LooMutationAttributes,
    actor: WriteActor,
    options: StateChangeOptions,
  ): Promise<StateChangeResult> {
    const attempt = async (tx: Prisma.TransactionClient) => {
      await this.lockForStateChange(tx, id, dependsOn);
      const checked = await check(tx);
      if (checked.status !== "ok") return checked;
      const result = await this.updateExisting(id, mutation, actor, {
        tx,
        expectedUpdatedAt: checked.base.updatedAt,
      });
      if (result.status === "conflict") return { status: "version_missed" as const };
      return result.status === "updated" ? { status: "updated" as const } : result;
    };

    for (let i = 1; i <= MAX_STATE_CHANGE_ATTEMPTS; i++) {
      const result = options.tx
        ? await attempt(options.tx)
        : await this.prisma.$transaction(attempt);
      if (result.status === "updated") {
        const loo = options.tx
          ? await this.getMutationBase(id, options.tx).then((base) => base && stripAreaId(base))
          : await this.getById(id);
        if (!loo) throw new Error(`Failed to reload loo ${id} after update`);
        return { status: "updated", loo };
      }
      if (result.status !== "version_missed") return result;

      // The version guard missed even though the row was locked (should not
      // happen). Inside a caller's transaction, or when the caller pinned a
      // version, report a conflict; otherwise re-check against the new version.
      if (options.tx || (options.baseUpdatedAt !== undefined && options.baseUpdatedAt !== null)) {
        const current = await this.getMutationBase(id, options.tx ?? this.prisma);
        if (!current) return { status: "not_found" };
        return { status: "conflict", current: stripAreaId(current) };
      }
    }

    const current = await this.getMutationBase(id);
    if (!current) return { status: "not_found" };
    return { status: "conflict", current: stripAreaId(current) };
  }

  /**
   * Records that someone confirmed the loo is still there: sets
   * `verified_at = now()` and nothing else (no contributor, and `updated_at`
   * is left alone so edit forms holding a base version do not conflict). The
   * detail ETag still changes because it hashes the body. Like every write,
   * it records the caller's Auth0 sub (`null` when anonymous) in
   * `updated_by_sub`.
   */
  async verify(id: string, actorSub: string | null): Promise<VerifyResult> {
    const rows = await this.prisma.$transaction(async (tx) => {
      await setWriteActorSub(tx, actorSub);
      return tx.$queryRaw<Array<{ verified_at: Date }>>(Prisma.sql`
        UPDATE toilets
        SET verified_at = now()
        WHERE id = ${id} AND active IS TRUE
        RETURNING verified_at
      `);
    });
    const [row] = rows;
    if (row) return { status: "verified", verifiedAt: new Date(row.verified_at).toISOString() };

    const existing = await this.prisma.toilets.findUnique({
      where: { id },
      select: { active: true },
    });
    return existing ? { status: "removed" } : { status: "not_found" };
  }
}
