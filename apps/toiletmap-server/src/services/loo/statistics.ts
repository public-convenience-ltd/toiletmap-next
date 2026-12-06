import { Prisma, type PrismaClientInstance } from "../../prisma";

/**
 * Public dataset statistics for the website's explorer page (`GET /api/loos/statistics`):
 * headline counts and the same counts for every area. Aggregates only: no names, notes,
 * contributors or removal reasons.
 */

/** "Checked recently" means a `verified_at` within this many days. */
export const VERIFIED_WINDOW_DAYS = 365;

/** Counts for one group of toilets. Feature counts cover active toilets only. */
export type ToiletCounts = {
  /** On the map (`active = true`). */
  active: number;
  /** Removed from the map (`active = false`). */
  removed: number;
  accessible: number;
  noPayment: number;
  babyChange: number;
  radar: number;
  allGender: number;
  /** Active toilets verified within {@link VERIFIED_WINDOW_DAYS}. */
  verifiedRecently: number;
};

export type AreaStatistics = ToiletCounts & {
  name: string | null;
  type: string | null;
};

export type DatasetStatistics = {
  generatedAt: string;
  verifiedWindowDays: number;
  totals: ToiletCounts;
  /** Every area, including those with no toilets, ordered by name. */
  areas: AreaStatistics[];
  /** Toilets in no known area (the totals minus every area). */
  unassigned: ToiletCounts;
};

const COUNT_KEYS = [
  "active",
  "removed",
  "accessible",
  "noPayment",
  "babyChange",
  "radar",
  "allGender",
  "verifiedRecently",
] as const satisfies ReadonlyArray<keyof ToiletCounts>;

type RawCounts = {
  active: number;
  removed: number;
  accessible: number;
  no_payment: number;
  baby_change: number;
  radar: number;
  all_gender: number;
  verified_recently: number;
};

/** The count columns, over `loo` (a LEFT JOIN may leave every column null: count() skips those). */
const countColumns = (since: Date) => Prisma.sql`
  (count(loo.id) FILTER (WHERE loo.active IS TRUE))::int AS active,
  (count(loo.id) FILTER (WHERE loo.active IS FALSE))::int AS removed,
  (count(loo.id) FILTER (WHERE loo.active IS TRUE AND loo.accessible IS TRUE))::int AS accessible,
  (count(loo.id) FILTER (WHERE loo.active IS TRUE AND loo.no_payment IS TRUE))::int AS no_payment,
  (count(loo.id) FILTER (WHERE loo.active IS TRUE AND loo.baby_change IS TRUE))::int AS baby_change,
  (count(loo.id) FILTER (WHERE loo.active IS TRUE AND loo.radar IS TRUE))::int AS radar,
  (count(loo.id) FILTER (WHERE loo.active IS TRUE AND loo.all_gender IS TRUE))::int AS all_gender,
  (count(loo.id) FILTER (WHERE loo.active IS TRUE AND loo.verified_at >= ${since}))::int
    AS verified_recently
`;

const toCounts = (row: RawCounts | undefined): ToiletCounts => ({
  active: Number(row?.active ?? 0),
  removed: Number(row?.removed ?? 0),
  accessible: Number(row?.accessible ?? 0),
  noPayment: Number(row?.no_payment ?? 0),
  babyChange: Number(row?.baby_change ?? 0),
  radar: Number(row?.radar ?? 0),
  allGender: Number(row?.all_gender ?? 0),
  verifiedRecently: Number(row?.verified_recently ?? 0),
});

/**
 * Headline and per-area counts: two aggregate statements in one transaction (a few
 * milliseconds on the whole table).
 */
export const getDatasetStatistics = async (
  prisma: PrismaClientInstance,
  now: Date = new Date(),
): Promise<DatasetStatistics> => {
  const since = new Date(now.getTime() - VERIFIED_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const [totalRows, areaRows] = await prisma.$transaction([
    prisma.$queryRaw<RawCounts[]>(Prisma.sql`
      SELECT ${countColumns(since)}
      FROM toilets loo
    `),
    prisma.$queryRaw<Array<RawCounts & { name: string | null; type: string | null }>>(Prisma.sql`
      SELECT area.name, area.type, ${countColumns(since)}
      FROM areas area
      LEFT JOIN toilets loo ON loo.area_id = area.id
      GROUP BY area.id, area.name, area.type
      ORDER BY area.name ASC NULLS LAST, area.id ASC
    `),
  ]);

  const totals = toCounts(totalRows[0]);
  const areas = areaRows.map((row) => ({ name: row.name, type: row.type, ...toCounts(row) }));
  const unassigned = { ...totals };
  for (const area of areas) {
    for (const key of COUNT_KEYS) unassigned[key] -= area[key];
  }

  return {
    generatedAt: now.toISOString(),
    verifiedWindowDays: VERIFIED_WINDOW_DAYS,
    totals,
    areas,
    unassigned,
  };
};
