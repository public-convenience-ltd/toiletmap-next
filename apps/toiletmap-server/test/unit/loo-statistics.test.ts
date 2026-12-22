import { FeatureAnswersSchema, StatisticsResponseSchema } from "@toiletmap/api-contract";
import { describe, expect, it } from "vitest";
import type { Prisma, PrismaClientInstance } from "../../src/prisma";
import { getDatasetStatistics, toFeatureAnswers } from "../../src/services/loo/statistics";

/** A client whose two statements return `totals` and `areas`, recording the SQL. */
const fakePrisma = (totals: Record<string, number>, areas: Record<string, unknown>[] = []) => {
  const statements: Prisma.Sql[] = [];
  const prisma = {
    $queryRaw: (sql: Prisma.Sql) => {
      statements.push(sql);
      return sql;
    },
    $transaction: async (queries: unknown[]) => [[totals], areas, ...queries.slice(2)],
  } as unknown as PrismaClientInstance;
  return { prisma, statements };
};

describe("toFeatureAnswers", () => {
  it("reads yes, no and unknown for each feature", () => {
    const answers = toFeatureAnswers({
      accessible_yes: 5,
      accessible_no: 3,
      accessible_unknown: 2,
      all_gender_yes: 1,
    } as never);
    expect(answers.accessible).toEqual({ yes: 5, no: 3, unknown: 2 });
    expect(FeatureAnswersSchema.parse(answers)).toEqual(answers);
  });

  it("is all zeros without a row", () => {
    const answers = toFeatureAnswers(undefined);
    expect(Object.keys(answers)).toEqual([
      "accessible",
      "noPayment",
      "babyChange",
      "radar",
      "allGender",
    ]);
    for (const value of Object.values(answers)) {
      expect(value).toEqual({ yes: 0, no: 0, unknown: 0 });
    }
  });
});

describe("getDatasetStatistics", () => {
  it("counts every answer in the totals statement, in one pass over the table", async () => {
    const row = {
      active: 10,
      removed: 1,
      verified_recently: 2,
      accessible_yes: 4,
      accessible_no: 5,
      accessible_unknown: 1,
      noPayment_yes: 6,
      noPayment_no: 0,
      noPayment_unknown: 4,
      babyChange_yes: 2,
      radar_yes: 1,
      allGender_yes: 3,
    };
    const { prisma, statements } = fakePrisma(row);
    const body = await getDatasetStatistics(prisma, new Date("2026-12-01T00:00:00Z"));

    expect(StatisticsResponseSchema.parse(body)).toEqual(body);
    expect(body.featureAnswers.accessible).toEqual({ yes: 4, no: 5, unknown: 1 });
    expect(body.featureAnswers.noPayment).toEqual({ yes: 6, no: 0, unknown: 4 });
    // Existing fields keep their meaning.
    expect(body.totals).toEqual({
      active: 10,
      removed: 1,
      accessible: 4,
      noPayment: 6,
      babyChange: 2,
      radar: 1,
      allGender: 3,
      verifiedRecently: 2,
    });

    const [totals, areas] = statements.map((sql) => sql.sql);
    expect(statements).toHaveLength(2);
    expect(totals.match(/FROM toilets/g)).toHaveLength(1);
    for (const column of ["accessible", "no_payment", "baby_change", "radar", "all_gender"]) {
      expect(totals).toContain(`loo.active IS TRUE AND loo.${column} IS TRUE`);
      expect(totals).toContain(`loo.active IS TRUE AND loo.${column} IS FALSE`);
      expect(totals).toContain(`loo.active IS TRUE AND loo.${column} IS NULL`);
    }
    // One statement for the areas, reading the toilets once, with every answer column.
    expect(areas.match(/JOIN toilets/g)).toHaveLength(1);
    for (const column of ["accessible", "no_payment", "baby_change", "radar", "all_gender"]) {
      expect(areas).toContain(`loo.active IS TRUE AND loo.${column} IS NULL`);
    }
  });

  it("gives each area its answers, and unassigned the rest", async () => {
    const totals = {
      active: 10,
      accessible_yes: 4,
      accessible_no: 5,
      accessible_unknown: 1,
      allGender_unknown: 10,
    };
    const area = {
      name: "Bath",
      type: "district",
      active: 7,
      accessible_yes: 3,
      accessible_no: 3,
      accessible_unknown: 1,
      allGender_unknown: 7,
    };
    const { prisma } = fakePrisma(totals, [area]);
    const body = await getDatasetStatistics(prisma, new Date("2026-12-01T00:00:00Z"));

    expect(StatisticsResponseSchema.parse(body)).toEqual(body);
    expect(body.areas[0].featureAnswers.accessible).toEqual({ yes: 3, no: 3, unknown: 1 });
    expect(body.areas[0].featureAnswers.allGender).toEqual({ yes: 0, no: 0, unknown: 7 });
    expect(body.areas[0].accessible).toBe(3);
    expect(body.unassigned.accessible).toBe(1);
    expect(body.unassigned.featureAnswers.accessible).toEqual({ yes: 1, no: 2, unknown: 0 });
    expect(body.unassigned.featureAnswers.allGender).toEqual({ yes: 0, no: 0, unknown: 3 });
    // The totals' answers are left alone.
    expect(body.featureAnswers.accessible).toEqual({ yes: 4, no: 5, unknown: 1 });
  });
});
