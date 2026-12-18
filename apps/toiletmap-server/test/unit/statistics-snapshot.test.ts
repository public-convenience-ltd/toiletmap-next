/**
 * The daily statistics snapshot (src/services/statistics-snapshot.ts) without a database: the
 * day it is for, how the aggregate row becomes the snapshot, what a rerun says, and what it
 * logs. The query itself runs against the database in
 * test/integration/statistics-snapshot.spec.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrismaClientInstance } from "../../src/prisma";
import { VERIFIED_WINDOW_DAYS } from "../../src/services/loo/statistics";
import {
  readStatisticsSnapshot,
  recordStatisticsSnapshot,
  runStatisticsSnapshot,
  snapshotDay,
} from "../../src/services/statistics-snapshot";
import { captureLogs } from "../helpers/logs";
import { buildTestEnv } from "../integration/utils/env";

afterEach(() => vi.restoreAllMocks());

const FEATURES = [
  "accessible",
  "noPayment",
  "babyChange",
  "radar",
  "allGender",
  "attended",
  "automatic",
  "men",
  "women",
  "urinalOnly",
  "children",
];

/** A client whose aggregate query returns `row` and whose insert reports `inserted` rows. */
const fakePrisma = (row: Record<string, number> | undefined, inserted = 1) => {
  const queryRaw = vi.fn(async () => (row ? [row] : []));
  const executeRaw = vi.fn(async () => inserted);
  return {
    prisma: { $queryRaw: queryRaw, $executeRaw: executeRaw } as unknown as PrismaClientInstance,
    queryRaw,
    executeRaw,
  };
};

/** The SQL text and values of a Prisma.sql template passed to a fake. */
const sqlOf = (mock: ReturnType<typeof vi.fn>, call = 0) => {
  const query = mock.mock.calls[call]?.[0] as { sql: string; values: unknown[] };
  return { text: query.sql, values: query.values };
};

describe("snapshotDay", () => {
  it("is the UTC date of the scheduled time", () => {
    expect(snapshotDay(new Date("2026-12-18T00:17:00.000Z"))).toBe("2026-12-18");
    // 23:30 in London on 31 March (BST) is 22:30 UTC: still 31 March.
    expect(snapshotDay(new Date("2026-03-31T22:30:00.000Z"))).toBe("2026-03-31");
    expect(snapshotDay(new Date("2026-12-31T23:59:59.999Z"))).toBe("2026-12-31");
  });
});

describe("readStatisticsSnapshot", () => {
  const now = new Date("2026-12-18T00:17:00.000Z");

  it("turns the aggregate row into the snapshot, with every tri-state feature", async () => {
    const row: Record<string, number> = { active: 100, removed: 7, verified_recently: 9 };
    FEATURES.forEach((feature, i) => {
      row[`${feature}_yes`] = i;
      row[`${feature}_no`] = 2 * i;
      row[`${feature}_unknown`] = 100 - 3 * i;
    });
    const { prisma, queryRaw } = fakePrisma(row);

    const snapshot = await readStatisticsSnapshot(prisma, now);

    expect(snapshot).toMatchObject({
      day: "2026-12-18",
      verifiedWindowDays: VERIFIED_WINDOW_DAYS,
      active: 100,
      removed: 7,
      verifiedRecently: 9,
    });
    expect(Object.keys(snapshot.featureAnswers)).toEqual(FEATURES);
    expect(snapshot.featureAnswers.allGender).toEqual({ yes: 4, no: 8, unknown: 88 });
    // One statement, over every toilet, with the window counted back from the scheduled time.
    expect(queryRaw).toHaveBeenCalledTimes(1);
    const { text, values } = sqlOf(queryRaw);
    expect(text).toMatch(/FROM toilets\s*$/);
    expect(values).toEqual([new Date(now.getTime() - VERIFIED_WINDOW_DAYS * 24 * 60 * 60 * 1000)]);
    for (const feature of FEATURES) {
      for (const answer of ["yes", "no", "unknown"]) {
        expect(text).toContain(`AS "${feature}_${answer}"`);
      }
    }
    expect(text).toContain("all_gender IS NULL");
    expect(text).toContain("urinal_only IS FALSE");
  });

  it("counts nothing as zero", async () => {
    const snapshot = await readStatisticsSnapshot(fakePrisma(undefined).prisma, now);
    expect(snapshot.active).toBe(0);
    expect(snapshot.featureAnswers.radar).toEqual({ yes: 0, no: 0, unknown: 0 });
  });
});

describe("recordStatisticsSnapshot", () => {
  const now = new Date("2026-12-18T00:17:00.000Z");

  it("inserts the day once: ON CONFLICT (day) DO NOTHING", async () => {
    const { prisma, executeRaw } = fakePrisma({ active: 1, removed: 0, verified_recently: 0 });
    await expect(recordStatisticsSnapshot(prisma, now)).resolves.toMatchObject({
      status: "recorded",
      snapshot: { day: "2026-12-18" },
    });
    const { text, values } = sqlOf(executeRaw);
    expect(text).toContain("ON CONFLICT (day) DO NOTHING");
    expect(values[0]).toBe("2026-12-18");
  });

  it("says so when the day was already recorded", async () => {
    const { prisma } = fakePrisma({ active: 1, removed: 0, verified_recently: 0 }, 0);
    await expect(recordStatisticsSnapshot(prisma, now)).resolves.toMatchObject({
      status: "already-recorded",
    });
  });
});

describe("runStatisticsSnapshot", () => {
  it("logs the failure and throws, without a database", async () => {
    const lines = captureLogs();
    const env = buildTestEnv({ HYPERDRIVE: undefined, TEST_HYPERDRIVE: undefined });
    await expect(runStatisticsSnapshot(env, new Date())).rejects.toThrow(
      "No database connection string available for the statistics snapshot.",
    );
    expect(lines.some((line) => line.includes("Statistics snapshot failed"))).toBe(true);
  });
});
