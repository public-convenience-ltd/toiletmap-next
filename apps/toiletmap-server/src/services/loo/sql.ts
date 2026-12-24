import type { LooSearchSort } from "@toiletmap/api-contract/limits";
import { MAX_HISTORY_ROWS } from "../../common/constants";
import { Prisma } from "../../prisma";
import type { SearchQuery } from "../../routes/loos/schemas";
import type { RawLooRow } from "./types";

// Centralised SQL fragments for read-heavy loo operations.

/**
 * The columns of the raw SQL reads, keyed by the field of `RawLooRowSchema` each one fills, so
 * that a field the schema needs and the query leaves out does not compile.
 */
const BASE_COLUMNS: readonly Prisma.Sql[] = Object.values({
  id: Prisma.sql`loo.id`,
  name: Prisma.sql`loo.name`,
  created_at: Prisma.sql`loo.created_at`,
  updated_at: Prisma.sql`loo.updated_at`,
  verified_at: Prisma.sql`loo.verified_at`,
  geohash: Prisma.sql`loo.geohash`,
  accessible: Prisma.sql`loo.accessible`,
  active: Prisma.sql`loo.active`,
  all_gender: Prisma.sql`loo.all_gender`,
  attended: Prisma.sql`loo.attended`,
  automatic: Prisma.sql`loo.automatic`,
  baby_change: Prisma.sql`loo.baby_change`,
  children: Prisma.sql`loo.children`,
  men: Prisma.sql`loo.men`,
  women: Prisma.sql`loo.women`,
  urinal_only: Prisma.sql`loo.urinal_only`,
  notes: Prisma.sql`loo.notes`,
  no_payment: Prisma.sql`loo.no_payment`,
  payment_details: Prisma.sql`loo.payment_details`,
  removal_reason: Prisma.sql`loo.removal_reason`,
  removal_category: Prisma.sql`loo.removal_category`,
  duplicate_of: Prisma.sql`loo.duplicate_of`,
  opening_times: Prisma.sql`loo.opening_times`,
  radar: Prisma.sql`loo.radar`,
  location: Prisma.sql`loo.location`,
  area_id: Prisma.sql`loo.area_id`,
  area_name: Prisma.sql`area.name AS area_name`,
  area_type: Prisma.sql`area.type AS area_type`,
  // The count only: contributor names stay out of these reads.
  contributors_count: Prisma.sql`COALESCE(cardinality(loo.contributors), 0)::int AS contributors_count`,
} satisfies Record<keyof RawLooRow, Prisma.Sql>);

const joinColumns = (columns: readonly Prisma.Sql[]) => Prisma.join(columns, ",\n      ");

const buildSelectClause = (...extraColumns: Prisma.Sql[]) => Prisma.sql`
    SELECT
      ${joinColumns([...BASE_COLUMNS, ...extraColumns])}
  `;

const LOO_FROM_WITH_AREA = Prisma.sql`
  FROM toilets loo
  LEFT JOIN areas area ON area.id = loo.area_id
`;

const SORT_ORDER_SQL: Record<LooSearchSort, Prisma.Sql> = {
  "updated-desc": Prisma.sql`loo.updated_at DESC NULLS LAST`,
  "updated-asc": Prisma.sql`loo.updated_at ASC NULLS LAST`,
  "created-desc": Prisma.sql`loo.created_at DESC NULLS LAST`,
  "created-asc": Prisma.sql`loo.created_at ASC NULLS LAST`,
  "verified-desc": Prisma.sql`loo.verified_at DESC NULLS LAST`,
  "verified-asc": Prisma.sql`loo.verified_at ASC NULLS LAST`,
  "name-asc": Prisma.sql`loo.name ASC NULLS LAST`,
  "name-desc": Prisma.sql`loo.name DESC NULLS LAST`,
};

const escapeForLike = (value: string) => value.replace(/[%_\\]/g, (char) => `\\${char}`);

// Both builders take the column as a `Prisma.sql` fragment, never a string, so no caller input can
// name a column.
const likeCondition = (column: Prisma.Sql, term: string) =>
  Prisma.sql`${column} ILIKE ${term} ESCAPE '\\'`;

const addNullableBooleanCondition = (
  column: Prisma.Sql,
  value: boolean | null | undefined,
  conditions: Prisma.Sql[],
) => {
  if (value === undefined) return;
  conditions.push(
    value === null ? Prisma.sql`${column} IS NULL` : Prisma.sql`${column} = ${value}`,
  );
};

const buildSearchFilterConditions = (params: SearchQuery) => {
  const conditions: Prisma.Sql[] = [];

  if (params.search) {
    const likeTerm = `%${escapeForLike(params.search)}%`;
    conditions.push(
      Prisma.sql`(
        LOWER(loo.id) = LOWER(${params.search}) OR
        ${likeCondition(Prisma.sql`loo.name`, likeTerm)} OR
        ${likeCondition(Prisma.sql`loo.geohash`, likeTerm)} OR
        ${likeCondition(Prisma.sql`loo.notes`, likeTerm)}
      )`,
    );
  }

  if (params.areaName) {
    const likeTerm = `%${escapeForLike(params.areaName)}%`;
    conditions.push(likeCondition(Prisma.sql`area.name`, likeTerm));
  }

  if (params.area) {
    conditions.push(Prisma.sql`LOWER(area.name) = LOWER(${params.area})`);
  }

  if (params.areaType) {
    const likeTerm = `%${escapeForLike(params.areaType)}%`;
    conditions.push(likeCondition(Prisma.sql`area.type`, likeTerm));
  }

  addNullableBooleanCondition(Prisma.sql`loo.active`, params.active, conditions);
  addNullableBooleanCondition(Prisma.sql`loo.accessible`, params.accessible, conditions);
  addNullableBooleanCondition(Prisma.sql`loo.all_gender`, params.allGender, conditions);
  addNullableBooleanCondition(Prisma.sql`loo.radar`, params.radar, conditions);
  addNullableBooleanCondition(Prisma.sql`loo.baby_change`, params.babyChange, conditions);
  addNullableBooleanCondition(Prisma.sql`loo.no_payment`, params.noPayment, conditions);

  if (params.verified !== undefined) {
    conditions.push(
      params.verified
        ? Prisma.sql`loo.verified_at IS NOT NULL`
        : Prisma.sql`loo.verified_at IS NULL`,
    );
  }

  if (params.hasLocation !== undefined) {
    conditions.push(
      params.hasLocation
        ? Prisma.sql`loo.geography IS NOT NULL`
        : Prisma.sql`loo.geography IS NULL`,
    );
  }

  return conditions;
};

const buildWhereClauseFromConditions = (conditions: Prisma.Sql[]) =>
  conditions.length ? Prisma.sql`WHERE ${Prisma.join(conditions, " AND ")}` : Prisma.sql``;

const buildSearchWhereClause = (params: SearchQuery) =>
  buildWhereClauseFromConditions(buildSearchFilterConditions(params));

type BuildSearchQueryArgs = {
  params: SearchQuery;
  limit: number;
  offset: number;
};

/**
 * Builds the SQL queries for searching loos with pagination.
 * Returns both the data query and the count query.
 */
export const buildSearchQueries = ({ params, limit, offset }: BuildSearchQueryArgs) => {
  const orderExpression = SORT_ORDER_SQL[params.sort] ?? SORT_ORDER_SQL["updated-desc"];
  const orderSql = Prisma.sql`ORDER BY ${Prisma.join([orderExpression, Prisma.sql`loo.id ASC`])}`;
  const whereClause = buildSearchWhereClause(params);

  const dataQuery = Prisma.sql`
    ${buildSelectClause()}
    ${LOO_FROM_WITH_AREA}
    ${whereClause}
    ${orderSql}
    LIMIT ${limit}
    OFFSET ${offset}
  `;

  const countQuery = Prisma.sql`
    SELECT COUNT(*)::bigint AS count
    ${LOO_FROM_WITH_AREA}
    ${whereClause}
  `;

  return { dataQuery, countQuery };
};

/**
 * Builds a SQL query to select loos by a list of IDs.
 * Preserves the order of IDs in the result.
 */
export const buildSelectByIdsQuery = (ids: readonly string[]) => {
  if (!ids.length) throw new Error("buildSelectByIdsQuery requires ids");
  return Prisma.sql`
    ${buildSelectClause()}
    ${LOO_FROM_WITH_AREA}
    WHERE loo.id = ANY(${ids})
    ORDER BY array_position(${ids}, loo.id)
  `;
};

/**
 * An audit snapshot with only its last two `contributors`, the most any reader needs
 * (`isLegacyLocationReport` compares them). Every edit adds a name and every snapshot stores the
 * whole list, so untrimmed, a history grows with the square of its edits.
 */
const withLastContributors = (column: "record" | "old_record") => {
  const snapshot = Prisma.raw(`newest.${column}`);
  return Prisma.sql`
    CASE WHEN jsonb_typeof(${snapshot} -> 'contributors') = 'array'
      THEN jsonb_set(${snapshot}, '{contributors}',
        jsonb_path_query_array(${snapshot} -> 'contributors', '$[last-1 to last]'))
      ELSE ${snapshot}
    END AS ${Prisma.raw(column)}`;
};

/**
 * One toilet's newest {@link MAX_HISTORY_ROWS} audit rows, in recording order (`ts`, then
 * `id`): `id` and `record`, plus `old_record` on request, each with only its last two
 * contributors. The filter is `record ->> 'id' = $1` so that it matches the expression index
 * record_version_toilet_id_ts; `record: { path: ["id"], equals }` in Prisma compiles to a
 * different expression and reads the whole table. The plan is pinned by
 * test/integration/loos.history.spec.ts.
 */
export const buildAuditHistoryQuery = (id: string, options: { oldRecord?: boolean } = {}) =>
  Prisma.sql`
    SELECT newest.id, ${withLastContributors("record")}${
      options.oldRecord ? Prisma.sql`, ${withLastContributors("old_record")}` : Prisma.empty
    }
    FROM (
      SELECT rv.id, rv.ts, rv.record, rv.old_record
      FROM audit.record_version rv
      WHERE rv.record ->> 'id' = ${id}
      ORDER BY rv.ts DESC, rv.id DESC
      LIMIT ${MAX_HISTORY_ROWS}
    ) newest
    ORDER BY newest.ts ASC, newest.id ASC
  `;

export type ProximityOptions = {
  /** Include removed (inactive) loos. Defaults to active loos only. */
  includeInactive?: boolean;
  /** Leave this loo out of the results (e.g. the one being edited). */
  excludeId?: string;
};

/**
 * Builds a SQL query to find loos within a certain radius of a point, nearest
 * first. Only active loos are returned unless `includeInactive` is set.
 *
 * `ST_DistanceSphere` decides, but no index serves it, so `ST_DWithin` narrows the rows first
 * (idx_toilets_geography). It measures on the spheroid, up to about 0.6% further than the
 * sphere, so it reaches 1% and 1 m past the radius to lose no row.
 */
export const buildProximityQuery = (
  lat: number,
  lng: number,
  radius: number,
  { includeInactive = false, excludeId }: ProximityOptions = {},
) => {
  const distanceSql = Prisma.sql`ST_DistanceSphere(
    loo.geography::geometry,
    ST_MakePoint(${lng}, ${lat})
  )`;

  const conditions: Prisma.Sql[] = [
    Prisma.sql`ST_DWithin(
      loo.geography,
      ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)::geography,
      ${radius * 1.01 + 1}
    )`,
    Prisma.sql`${distanceSql} <= ${radius}`,
  ];
  if (!includeInactive) conditions.push(Prisma.sql`loo.active = TRUE`);
  if (excludeId) conditions.push(Prisma.sql`loo.id <> ${excludeId}`);

  return Prisma.sql`
    ${buildSelectClause(Prisma.sql`${distanceSql} AS distance`)}
    ${LOO_FROM_WITH_AREA}
    WHERE ${Prisma.join(conditions, " AND ")}
    ORDER BY distance ASC, loo.id ASC
  `;
};
