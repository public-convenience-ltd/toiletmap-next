import type { FeatureAnswers, StatisticsResponse, ToiletCounts } from "@toiletmap/api-contract";
import { Prisma, type PrismaClientInstance } from "../../prisma";

/**
 * Public dataset statistics for the website's explorer page (`GET /api/loos/statistics`):
 * headline counts and the same counts for every area. Aggregates only: no names, notes,
 * contributors or removal reasons.
 */

/** "Verified recently" means a `verified_at` within this many days. */
export const VERIFIED_WINDOW_DAYS = 365;

/*
 * The response is `StatisticsResponseSchema` (@toiletmap/api-contract). Counts cover one
 * group of toilets: `active` and `removed` by `active`, the feature counts and
 * `verifiedRecently` (within {@link VERIFIED_WINDOW_DAYS}) active toilets only. `areas`
 * lists every area, including those with no toilets, ordered by name; `unassigned` is
 * the totals minus every area. `featureAnswers` splits each feature's active toilets into
 * yes, no and unknown (null): for the whole dataset, for each area and for `unassigned`.
 */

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

/** The features `featureAnswers` covers, each with its `toilets` column. */
const ANSWER_COLUMNS = {
  accessible: "accessible",
  noPayment: "no_payment",
  babyChange: "baby_change",
  radar: "radar",
  allGender: "all_gender",
} as const satisfies Record<keyof FeatureAnswers, string>;

type AnswerKey = keyof typeof ANSWER_COLUMNS;
type RawAnswers = Record<`${AnswerKey}_${"yes" | "no" | "unknown"}`, number>;

/** Yes, no and unknown counts over active toilets for each feature, in the same pass. */
const answerColumns = Prisma.join(
  Object.entries(ANSWER_COLUMNS).flatMap(([key, column]) =>
    (
      [
        ["yes", "IS TRUE"],
        ["no", "IS FALSE"],
        ["unknown", "IS NULL"],
      ] as const
    ).map(([answer, test]) =>
      // Constants only: no caller input reaches Prisma.raw.
      Prisma.raw(
        `(count(loo.id) FILTER (WHERE loo.active IS TRUE AND loo.${column} ${test}))::int AS "${key}_${answer}"`,
      ),
    ),
  ),
  ",\n",
);

/** Exported for tests. */
export const toFeatureAnswers = (row: Partial<RawAnswers> | undefined): FeatureAnswers => {
  const answers = {} as FeatureAnswers;
  for (const key of Object.keys(ANSWER_COLUMNS) as AnswerKey[]) {
    answers[key] = {
      yes: Number(row?.[`${key}_yes`] ?? 0),
      no: Number(row?.[`${key}_no`] ?? 0),
      unknown: Number(row?.[`${key}_unknown`] ?? 0),
    };
  }
  return answers;
};

/**
 * Headline and per-area counts: two aggregate statements in one transaction (a few
 * milliseconds on the whole table), each reading the toilets once.
 */
export const getDatasetStatistics = async (
  prisma: PrismaClientInstance,
  now: Date = new Date(),
): Promise<StatisticsResponse> => {
  const since = new Date(now.getTime() - VERIFIED_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  const [totalRows, areaRows] = await prisma.$transaction([
    prisma.$queryRaw<Array<RawCounts & RawAnswers>>(Prisma.sql`
      SELECT ${countColumns(since)}, ${answerColumns}
      FROM toilets loo
    `),
    prisma.$queryRaw<
      Array<RawCounts & RawAnswers & { name: string | null; type: string | null }>
    >(Prisma.sql`
      SELECT area.name, area.type, ${countColumns(since)}, ${answerColumns}
      FROM areas area
      LEFT JOIN toilets loo ON loo.area_id = area.id
      GROUP BY area.id, area.name, area.type
      ORDER BY area.name ASC NULLS LAST, area.id ASC
    `),
  ]);

  const totals = toCounts(totalRows[0]);
  const featureAnswers = toFeatureAnswers(totalRows[0]);
  const areas = areaRows.map((row) => ({
    name: row.name,
    type: row.type,
    ...toCounts(row),
    featureAnswers: toFeatureAnswers(row),
  }));
  const unassigned = { ...totals, featureAnswers: structuredClone(featureAnswers) };
  for (const area of areas) {
    for (const key of COUNT_KEYS) unassigned[key] -= area[key];
    for (const key of Object.keys(ANSWER_COLUMNS) as AnswerKey[]) {
      for (const answer of ["yes", "no", "unknown"] as const) {
        unassigned.featureAnswers[key][answer] -= area.featureAnswers[key][answer];
      }
    }
  }

  return {
    generatedAt: now.toISOString(),
    verifiedWindowDays: VERIFIED_WINDOW_DAYS,
    totals,
    featureAnswers,
    areas,
    unassigned,
  };
};
