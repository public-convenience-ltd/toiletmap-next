/**
 * The daily statistics snapshot (src/services/statistics-snapshot.ts, migration
 * 20261218120000_dataset_statistics_daily.sql), run by scheduled() beside the dataset export
 * and the retention step. Runs as the worker's database role.
 *
 * Fixed days far from today, so no other spec's scheduled() run records the same day. Counts
 * are checked as differences around rows this file seeds, so other rows in the database do
 * not matter.
 */
import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import worker from "../../src/index";
import { createPrismaClient } from "../../src/prisma";
import { DATASET_EXPORT_CRON } from "../../src/services/export";
import { getDatasetStatistics, VERIFIED_WINDOW_DAYS } from "../../src/services/loo/statistics";
import {
  readStatisticsSnapshot,
  recordStatisticsSnapshot,
  type StatisticsSnapshot,
  snapshotDay,
} from "../../src/services/statistics-snapshot";
import { createCapturingExecutionContext } from "../helpers/worker";
import { getPrismaClient } from "./setup";
import { cleanupManager } from "./utils/cleanup";
import { buildTestEnv, getTestDatabaseUrl } from "./utils/env";
import { FakeR2Bucket } from "./utils/r2-fake";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2031-03-04T00:17:00.000Z");

const web = (() => {
  const url = new URL(getTestDatabaseUrl());
  url.username = "toiletmap_web";
  url.password = "toiletmap_web";
  return createPrismaClient(url.toString());
})();

afterAll(async () => {
  await web.$disconnect();
});

const at = (time: Date) => {
  cleanupManager.trackStatisticsDay(snapshotDay(time));
  return time;
};

type Seed = {
  active: boolean | null;
  verified_at?: Date | null;
  accessible?: boolean | null;
  all_gender?: boolean | null;
  urinal_only?: boolean | null;
  men?: boolean | null;
};

/** Inserts toilets with exactly these columns (everything else null), deleted after the file. */
const seed = async (rows: Seed[]) => {
  const data = rows.map((row) => ({ id: randomBytes(12).toString("hex"), ...row }));
  await getPrismaClient().toilets.createMany({ data });
  for (const { id } of data) cleanupManager.trackLoo(id);
};

const row = (time: Date) =>
  getPrismaClient().dataset_statistics_daily.findUnique({
    where: { day: new Date(`${snapshotDay(time)}T00:00:00Z`) },
  });

const difference = (after: StatisticsSnapshot, before: StatisticsSnapshot) => ({
  active: after.active - before.active,
  removed: after.removed - before.removed,
  verifiedRecently: after.verifiedRecently - before.verifiedRecently,
  features: Object.fromEntries(
    Object.entries(after.featureAnswers).map(([feature, counts]) => {
      const was = before.featureAnswers[feature as keyof StatisticsSnapshot["featureAnswers"]];
      return [
        feature,
        {
          yes: counts.yes - was.yes,
          no: counts.no - was.no,
          unknown: counts.unknown - was.unknown,
        },
      ];
    }),
  ),
});

describe("Statistics snapshot", () => {
  it("counts what /statistics counts, and splits every feature into yes, no and unknown", async () => {
    const before = await readStatisticsSnapshot(web, NOW);
    await seed([
      // Active, verified a day before NOW: verified recently.
      {
        active: true,
        verified_at: new Date(NOW.getTime() - DAY),
        all_gender: true,
        accessible: false,
      },
      // Active, verified just outside the window.
      {
        active: true,
        verified_at: new Date(NOW.getTime() - (VERIFIED_WINDOW_DAYS + 1) * DAY),
        all_gender: false,
      },
      // Active, nothing known.
      { active: true },
      { active: true, urinal_only: true, men: false },
      // Removed: counted as removed, never in the answers.
      { active: false, all_gender: true, verified_at: new Date(NOW.getTime() - DAY) },
      // Neither active nor removed.
      { active: null, all_gender: true },
    ]);
    const after = await readStatisticsSnapshot(web, NOW);

    const change = difference(after, before);
    expect(change).toMatchObject({ active: 4, removed: 1, verifiedRecently: 1 });
    expect(change.features.allGender).toEqual({ yes: 1, no: 1, unknown: 2 });
    expect(change.features.accessible).toEqual({ yes: 0, no: 1, unknown: 3 });
    expect(change.features.urinalOnly).toEqual({ yes: 1, no: 0, unknown: 3 });
    expect(change.features.men).toEqual({ yes: 0, no: 1, unknown: 3 });
    expect(change.features.babyChange).toEqual({ yes: 0, no: 0, unknown: 4 });

    // Every feature's answers add up to the toilets on the map.
    for (const [feature, counts] of Object.entries(after.featureAnswers)) {
      expect({ feature, total: counts.yes + counts.no + counts.unknown }).toEqual({
        feature,
        total: after.active,
      });
    }

    // The same definitions as GET /api/loos/statistics, with the same window.
    const { totals, verifiedWindowDays } = await getDatasetStatistics(getPrismaClient(), NOW);
    expect(after.verifiedWindowDays).toBe(verifiedWindowDays);
    expect({
      active: after.active,
      removed: after.removed,
      verifiedRecently: after.verifiedRecently,
      accessible: after.featureAnswers.accessible.yes,
      noPayment: after.featureAnswers.noPayment.yes,
      babyChange: after.featureAnswers.babyChange.yes,
      radar: after.featureAnswers.radar.yes,
      allGender: after.featureAnswers.allGender.yes,
    }).toEqual({
      active: totals.active,
      removed: totals.removed,
      verifiedRecently: totals.verifiedRecently,
      accessible: totals.accessible,
      noPayment: totals.noPayment,
      babyChange: totals.babyChange,
      radar: totals.radar,
      allGender: totals.allGender,
    });
  });

  it("records a day once, as toiletmap_web; a rerun the same day changes nothing", async () => {
    const time = at(new Date("2031-03-05T00:17:00.000Z"));
    const first = await recordStatisticsSnapshot(web, time);
    expect(first.status).toBe("recorded");

    const stored = await row(time);
    expect(stored).toMatchObject({
      source: "snapshot",
      verified_window_days: VERIFIED_WINDOW_DAYS,
      active: first.snapshot.active,
      removed: first.snapshot.removed,
      verified_recently: first.snapshot.verifiedRecently,
      feature_answers: first.snapshot.featureAnswers,
    });
    expect(stored?.generated_at).toBeInstanceOf(Date);

    await seed([{ active: true }]);
    // Later the same UTC day.
    const again = await recordStatisticsSnapshot(web, new Date("2031-03-05T23:59:00.000Z"));
    expect(again.status).toBe("already-recorded");
    expect(again.snapshot.active).toBe(first.snapshot.active + 1);
    expect(await row(time)).toEqual(stored);
  });

  describe("scheduled()", () => {
    const controller = (time: Date): ScheduledController => ({
      cron: DATASET_EXPORT_CRON,
      scheduledTime: at(time).getTime(),
      noRetry: () => undefined,
    });

    it("records the day even when the export refuses to publish", async () => {
      const time = new Date("2031-03-06T00:17:00.000Z");
      const bucket = new FakeR2Bucket();
      bucket.seed(
        "latest/manifest.json",
        JSON.stringify({
          schemaVersion: 1,
          generatedAt: "2000-01-01T00:17:00.000Z",
          date: "2000-01-01",
          rowCount: 100_000_000,
          licence: "CC-BY-4.0",
          files: [],
          archives: ["2000-01-01"],
        }),
      );
      const { ctx, settle } = createCapturingExecutionContext();

      await expect(
        worker.scheduled(controller(time), buildTestEnv({ EXPORTS: bucket.asBinding() }), ctx),
      ).rejects.toThrow(/refused/);

      const [exported, retention, snapshot] = await settle();
      expect(exported?.status).toBe("rejected");
      expect(retention?.status).toBe("fulfilled");
      expect(snapshot).toMatchObject({ status: "fulfilled", value: { status: "recorded" } });
      expect(await row(time)).not.toBeNull();
    });

    it("still publishes the export when the snapshot step fails", async () => {
      const time = new Date("2031-03-07T00:17:00.000Z");
      const prisma = getPrismaClient();
      // Make every insert into the table fail, for this test only.
      await prisma.$executeRawUnsafe(`
        CREATE OR REPLACE FUNCTION public.statistics_snapshot_spec_refuse() RETURNS trigger
          LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'snapshot refused by the spec'; END; $$
      `);
      await prisma.$executeRawUnsafe(`
        CREATE TRIGGER statistics_snapshot_spec_refuse
          BEFORE INSERT ON public.dataset_statistics_daily
          FOR EACH ROW EXECUTE FUNCTION public.statistics_snapshot_spec_refuse()
      `);
      try {
        const bucket = new FakeR2Bucket();
        const { ctx, settle } = createCapturingExecutionContext();

        await expect(
          worker.scheduled(controller(time), buildTestEnv({ EXPORTS: bucket.asBinding() }), ctx),
        ).rejects.toThrow(/snapshot refused by the spec/);

        const [exported, retention, snapshot] = await settle();
        expect(exported).toMatchObject({ status: "fulfilled", value: { status: "published" } });
        expect(retention?.status).toBe("fulfilled");
        expect(snapshot?.status).toBe("rejected");
        expect(bucket.text("latest/manifest.json")).not.toBeNull();
        expect(await row(time)).toBeNull();
      } finally {
        await prisma.$executeRawUnsafe(
          "DROP TRIGGER IF EXISTS statistics_snapshot_spec_refuse ON public.dataset_statistics_daily",
        );
        await prisma.$executeRawUnsafe(
          "DROP FUNCTION IF EXISTS public.statistics_snapshot_spec_refuse()",
        );
      }
    });
  });
});
