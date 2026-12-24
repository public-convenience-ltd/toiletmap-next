import { Prisma } from "../../../src/prisma";
import { getPrismaClient } from "../setup";

type PlanNode = Record<string, unknown>;

const indexNames = (node: PlanNode): string[] => [
  ...(typeof node["Index Name"] === "string" ? [node["Index Name"]] : []),
  ...((node.Plans as PlanNode[] | undefined) ?? []).flatMap(indexNames),
];

/**
 * The indexes the planner scans for `query`. The test tables are small, so it would rather read
 * all of them: sequential scans are switched off (for this transaction only) to ask the real
 * question, whether the query can use an index at all.
 */
export const indexesUsed = (query: Prisma.Sql): Promise<string[]> =>
  getPrismaClient().$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
    const [row] = await tx.$queryRaw<{ "QUERY PLAN": [{ Plan: PlanNode }] }[]>(
      Prisma.sql`EXPLAIN (FORMAT JSON) ${query}`,
    );
    if (!row) throw new Error("EXPLAIN returned no plan");
    return indexNames(row["QUERY PLAN"][0].Plan);
  });
