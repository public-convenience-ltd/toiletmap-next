/**
 * Toilet history lookups (LooService.getReports and getAuditSnapshots) read
 * audit.record_version through the expression index
 * record_version_toilet_id_ts
 * (migration 20261207010000_record_version_toilet_id_index.sql):
 * - the index exists, on (record ->> 'id', ts);
 * - the planner can use it for the query the service sends;
 * - only the newest MAX_HISTORY_ROWS are read, each with its last two contributors;
 * - `$queryRaw` returns the row id as a bigint and the snapshots as parsed
 *   JSON, the shapes the mappers were written for.
 */
import { describe, expect, it } from "vitest";
import { MAX_HISTORY_ROWS } from "../../src/common/constants";
import { LooService } from "../../src/services/loo";
import { buildAuditHistoryQuery } from "../../src/services/loo/sql";
import { getPrismaClient } from "./setup";
import { createFixtureFactory } from "./utils/fixtures";
import { indexesUsed } from "./utils/query-plan";

const INDEX_NAME = "record_version_toilet_id_ts";

const fixtures = createFixtureFactory();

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

    expect(await indexesUsed(buildAuditHistoryQuery(loo.id, options))).toEqual([INDEX_NAME]);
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

  it("reads only the last two contributors of each snapshot", async () => {
    const loo = await fixtures.loos.create({ name: "Many contributors loo" });
    for (const name of ["ann", "bob", "cat"]) {
      await fixtures.loos.update(loo.id, { notes: name }, name);
    }

    const rows = await getPrismaClient().$queryRaw<
      { record: { contributors: string[] }; old_record: { contributors: string[] } | null }[]
    >(buildAuditHistoryQuery(loo.id, { oldRecord: true }));
    expect(rows.at(-1)?.record.contributors).toEqual(["bob", "cat"]);
    expect(rows.at(-1)?.old_record?.contributors).toEqual(["ann", "bob"]);
    expect(rows[0]?.old_record).toBeNull();
  });

  it("reads only the newest rows, oldest first", async () => {
    const loo = await fixtures.loos.create({ name: "Long history loo" });
    // Later rows than the create's; every other pair shares a `ts`, so `id` has to break ties.
    const added = await getPrismaClient().$queryRaw<{ id: bigint }[]>`
      INSERT INTO audit.record_version
        (record_id, old_record_id, op, ts, table_oid, table_schema, table_name, record, old_record)
      SELECT rv.record_id, rv.record_id, 'UPDATE', rv.ts + (n / 2 + 1) * interval '1 microsecond',
        rv.table_oid, rv.table_schema, rv.table_name, rv.record, rv.record
      FROM audit.record_version rv, generate_series(1, ${MAX_HISTORY_ROWS}::int) n
      WHERE rv.record ->> 'id' = ${loo.id}
      ORDER BY n
      RETURNING id
    `;
    expect(added).toHaveLength(MAX_HISTORY_ROWS);

    const service = new LooService(getPrismaClient());
    const newest = added.map(({ id }) => String(id));
    const snapshots = await service.getAuditSnapshots(loo.id);
    expect(snapshots.map(({ id }) => id)).toEqual(newest);
    const reports = await service.getReports(loo.id);
    expect(reports.map(({ id }) => id).sort()).toEqual([...newest].sort());
  });
});
