import { FeatureAnswersSchema, StatisticsResponseSchema } from "@toiletmap/api-contract";
import { describe, expect, it } from "vitest";
import type { Prisma, PrismaClientInstance } from "../../src/prisma";
import { getDatasetStatistics, toFeatureAnswers } from "../../src/services/loo/statistics";

/** A client whose two statements return `totals` and no areas, recording the SQL. */
const fakePrisma = (totals: Record<string, number>) => {
  const statements: Prisma.Sql[] = [];
  const prisma = {
    $queryRaw: (sql: Prisma.Sql) => {
      statements.push(sql);
      return sql;
    },
    $transaction: async (queries: unknown[]) => [[totals], [], ...queries.slice(2)],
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
      accessible: 4,
      no_payment: 6,
      baby_change: 2,
      radar: 1,
      all_gender: 3,
      verified_recently: 2,
      accessible_yes: 4,
      accessible_no: 5,
      accessible_unknown: 1,
      noPayment_yes: 6,
      noPayment_no: 0,
      noPayment_unknown: 4,
    };
    const { prisma, statements } = fakePrisma(row);
    const body = await getDatasetStatistics(prisma, new Date("2026-12-01T00:00:00Z"));

    expect(StatisticsResponseSchema.parse(body)).toEqual(body);
    expect(body.featureAnswers.accessible).toEqual({ yes: 4, no: 5, unknown: 1 });
    expect(body.featureAnswers.noPayment).toEqual({ yes: 6, no: 0, unknown: 4 });
    // Existing fields keep their meaning.
    expect(body.totals.accessible).toBe(4);

    const [totals, areas] = statements.map((sql) => sql.sql);
    expect(statements).toHaveLength(2);
    expect(totals.match(/FROM toilets/g)).toHaveLength(1);
    for (const column of ["accessible", "no_payment", "baby_change", "radar", "all_gender"]) {
      expect(totals).toContain(`loo.active IS TRUE AND loo.${column} IS TRUE`);
      expect(totals).toContain(`loo.active IS TRUE AND loo.${column} IS FALSE`);
      expect(totals).toContain(`loo.active IS TRUE AND loo.${column} IS NULL`);
    }
    // Per-area counts are unchanged: no answers there.
    expect(areas).not.toContain("IS NULL");
  });
});
