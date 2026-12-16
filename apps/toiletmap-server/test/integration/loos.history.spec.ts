/**
 * Toilet history lookups (LooService.getReports and getAuditSnapshots) read
 * audit.record_version through the expression index
 * record_version_toilet_id_ts
 * (migration 20261207010000_record_version_toilet_id_index.sql):
 * - the index exists, on (record ->> 'id', ts);
 * - the planner can use it for the query the service sends;
 * - `$queryRaw` returns the row id as a bigint and the snapshots as parsed
 *   JSON, the shapes the mappers were written for.
 */
import { describe, expect, it } from "vitest";
import { Prisma } from "../../src/prisma";
import { LooService } from "../../src/services/loo";
import { buildAuditHistoryQuery } from "../../src/services/loo/sql";
import { getPrismaClient } from "./setup";
import { createFixtureFactory } from "./utils/fixtures";

const INDEX_NAME = "record_version_toilet_id_ts";

const fixtures = createFixtureFactory();

/** Every index a plan node (or one of its children) scans. */
const indexesUsed = (node: Record<string, unknown>): string[] => [
  ...(typeof node["Index Name"] === "string" ? [node["Index Name"]] : []),
  ...((node.Plans as Record<string, unknown>[] | undefined) ?? []).flatMap(indexesUsed),
];

describe("toilet history index", () => {
  it("exists on (record ->> 'id', ts)", async () => {
    const rows = await getPrismaClient().$queryRaw<{ indexdef: string }[]>`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'audit' AND tablename = 'record_version' AND indexname = ${INDEX_NAME}
    `;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.indexdef).toContain("((record ->> 'id'::text)), ts)");
    // Not partial: the planner needs no predicate proof to use it.
    expect(rows[0]?.indexdef).not.toMatch(/\bWHERE\b/);
  });

  it.each([
    ["getAuditSnapshots", {}],
    ["getReports", { oldRecord: true }],
  ])("serves the %s query", async (_method, options) => {
    const loo = await fixtures.loos.create({ name: "History index loo" });

    const plan = await getPrismaClient().$transaction(async (tx) => {
      // The test table is small, so the planner would rather read all of it.
      // Sequential scans are switched off (for this transaction only) to ask
      // the real question: can this query use the index at all?
      await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
      const [row] = await tx.$queryRaw<{ "QUERY PLAN": [{ Plan: Record<string, unknown> }] }[]>(
        Prisma.sql`EXPLAIN (FORMAT JSON) ${buildAuditHistoryQuery(loo.id, options)}`,
      );
      return row?.["QUERY PLAN"][0].Plan;
    });

    expect(plan).toBeDefined();
    expect(indexesUsed(plan ?? {})).toEqual([INDEX_NAME]);
  });

  it("returns bigint ids and parsed JSON snapshots, oldest first", async () => {
    const loo = await fixtures.loos.create({ name: "History shape loo" });
    await fixtures.loos.update(loo.id, { notes: "second" }, "history-tester");

    const rows = await getPrismaClient().$queryRaw<
      { id: unknown; record: Record<string, unknown>; old_record: unknown }[]
    >(buildAuditHistoryQuery(loo.id, { oldRecord: true }));
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const row of rows) {
      expect(typeof row.id).toBe("bigint");
      expect(row.record.id).toBe(loo.id);
    }
    expect(rows[0]?.old_record).toBeNull();
    expect(rows.at(-1)?.record.notes).toBe("second");
    expect(rows.at(-1)?.old_record).toMatchObject({ id: loo.id });
    const ids = rows.map((row) => row.id as bigint);
    expect(ids).toEqual([...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));

    // The service returns the same rows, in the same order.
    const service = new LooService(getPrismaClient());
    const snapshots = await service.getAuditSnapshots(loo.id);
    expect(snapshots.map((snapshot) => snapshot.id)).toEqual(ids.map(String));
    // getReports re-sorts by report time, so compare the ids as a set.
    const reports = await service.getReports(loo.id, { hydrate: true });
    expect(reports.map((report) => report.id).sort()).toEqual(ids.map(String).sort());
  });
});
