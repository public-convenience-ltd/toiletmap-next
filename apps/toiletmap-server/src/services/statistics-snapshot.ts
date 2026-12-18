import { Prisma, type PrismaClientInstance } from "../prisma";
import type { Env } from "../types";
import { errorForLog, logger } from "../utils/logger";
import { withPrisma } from "../with-prisma";
import { VERIFIED_WINDOW_DAYS } from "./loo/statistics";

/**
 * The daily statistics snapshot: once a day the scheduled() handler records the dataset's
 * headline statistics in `public.dataset_statistics_daily`, so trends can be charted later.
 * A day not recorded is lost (previews have no cron; a failed run leaves a gap): the R2
 * archive (`archive/YYYY-MM-DD/`) stays the source for anything else, such as per-area history.
 *
 * The counts mean what `GET /api/loos/statistics` means (src/services/loo/statistics.ts):
 * `active` and `removed` by `toilets.active` (true / false), `verifiedRecently` among active
 * toilets within {@link VERIFIED_WINDOW_DAYS}, and each feature's yes, no and unknown (null)
 * among active toilets. Aggregates only.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Every tri-state feature column of `toilets`, by its API name. All of them, not only those
 * charted today: history not recorded cannot be recovered, and each costs three counts in the
 * same pass.
 */
const FEATURE_COLUMNS = {
  accessible: "accessible",
  noPayment: "no_payment",
  babyChange: "baby_change",
  radar: "radar",
  allGender: "all_gender",
  attended: "attended",
  automatic: "automatic",
  men: "men",
  women: "women",
  urinalOnly: "urinal_only",
  children: "children",
} as const;

type Feature = keyof typeof FEATURE_COLUMNS;

const ANSWERS = { yes: "IS TRUE", no: "IS FALSE", unknown: "IS NULL" } as const;

type Answer = keyof typeof ANSWERS;

/** One feature's active toilets by answer: `yes + no + unknown` is `active`. */
type AnswerCounts = Record<Answer, number>;

export interface StatisticsSnapshot {
  /** The UTC date the snapshot is for, `YYYY-MM-DD`. */
  day: string;
  verifiedWindowDays: number;
  active: number;
  removed: number;
  verifiedRecently: number;
  featureAnswers: Record<Feature, AnswerCounts>;
}

type RawSnapshot = {
  active: number;
  removed: number;
  verified_recently: number;
} & Record<`${Feature}_${Answer}`, number>;

/** `count(*) FILTER (...)` for each feature and answer. Constants only reach Prisma.raw. */
const answerColumns = Prisma.raw(
  Object.entries(FEATURE_COLUMNS)
    .flatMap(([feature, column]) =>
      Object.entries(ANSWERS).map(
        ([answer, test]) =>
          `(count(*) FILTER (WHERE active IS TRUE AND ${column} ${test}))::int AS "${feature}_${answer}"`,
      ),
    )
    .join(",\n  "),
);

/** The UTC date of `now`, `YYYY-MM-DD`. */
export const snapshotDay = (now: Date): string => now.toISOString().slice(0, 10);

/** The snapshot's counts as of `now`: one aggregate statement over `toilets`. */
export const readStatisticsSnapshot = async (
  prisma: PrismaClientInstance,
  now: Date,
): Promise<StatisticsSnapshot> => {
  const since = new Date(now.getTime() - VERIFIED_WINDOW_DAYS * DAY_MS);
  const [row] = await prisma.$queryRaw<RawSnapshot[]>(Prisma.sql`
    SELECT
      (count(*) FILTER (WHERE active IS TRUE))::int AS active,
      (count(*) FILTER (WHERE active IS FALSE))::int AS removed,
      (count(*) FILTER (WHERE active IS TRUE AND verified_at >= ${since}))::int AS verified_recently,
      ${answerColumns}
    FROM toilets
  `);
  const featureAnswers = {} as Record<Feature, AnswerCounts>;
  for (const feature of Object.keys(FEATURE_COLUMNS) as Feature[]) {
    featureAnswers[feature] = {
      yes: Number(row?.[`${feature}_yes`] ?? 0),
      no: Number(row?.[`${feature}_no`] ?? 0),
      unknown: Number(row?.[`${feature}_unknown`] ?? 0),
    };
  }
  return {
    day: snapshotDay(now),
    verifiedWindowDays: VERIFIED_WINDOW_DAYS,
    active: Number(row?.active ?? 0),
    removed: Number(row?.removed ?? 0),
    verifiedRecently: Number(row?.verified_recently ?? 0),
    featureAnswers,
  };
};

export interface SnapshotOutcome {
  /** `recorded`, or `already-recorded` when the day had a row (a rerun): nothing changed. */
  status: "recorded" | "already-recorded";
  snapshot: StatisticsSnapshot;
}

/**
 * Reads the counts and records them for `now`'s UTC day, unless that day already has a row
 * (`ON CONFLICT (day) DO NOTHING`): the first run of a day wins, and reruns are harmless.
 */
export const recordStatisticsSnapshot = async (
  prisma: PrismaClientInstance,
  now: Date,
): Promise<SnapshotOutcome> => {
  const snapshot = await readStatisticsSnapshot(prisma, now);
  const inserted = await prisma.$executeRaw(Prisma.sql`
    INSERT INTO dataset_statistics_daily
      (day, source, verified_window_days, active, removed, verified_recently, feature_answers)
    VALUES (
      ${snapshot.day}::date, 'snapshot', ${snapshot.verifiedWindowDays}, ${snapshot.active},
      ${snapshot.removed}, ${snapshot.verifiedRecently},
      ${JSON.stringify(snapshot.featureAnswers)}::jsonb
    )
    ON CONFLICT (day) DO NOTHING
  `);
  return { status: inserted > 0 ? "recorded" : "already-recorded", snapshot };
};

/**
 * The snapshot step of the worker's `scheduled()` handler, with its own database client.
 * `now` is the cron's scheduled time, so the day is the day the run was for. Logs aggregate
 * counts only. Throws on failure, after logging, so the cron run shows as failed; the other
 * steps run regardless.
 */
export const runStatisticsSnapshot = async (env: Env, now: Date): Promise<SnapshotOutcome> => {
  try {
    return await withPrisma(env, "the statistics snapshot", async (prisma) => {
      const outcome = await recordStatisticsSnapshot(prisma, now);
      const { day, active, removed, verifiedRecently } = outcome.snapshot;
      logger.info("Statistics snapshot finished", {
        outcome: outcome.status,
        day,
        active,
        removed,
        verifiedRecently,
      });
      return outcome;
    });
  } catch (error) {
    logger.error("Statistics snapshot failed", { error: errorForLog(error) });
    throw error;
  }
};
