/**
 * `GET /api/loos/:id/reports` against the documented `ReportListResponse` component, with
 * and without `hydrate=true`. The bodies are real: the route, the LooService and its
 * mappers run over audit rows from a fake Prisma client, so no database is needed.
 * `satisfies` cannot see that a schema is strict, so this parses what is actually sent.
 */
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { responseComponents } from "../../src/docs/components";
import type { PrismaClientInstance } from "../../src/prisma";
import { loosRouter } from "../../src/routes/loos";
import { LooService } from "../../src/services/loo/loo.service";
import type { AppVariables, Env } from "../../src/types";

const LOO_ID = "0123456789abcdef01234567";

const created = {
  id: LOO_ID,
  name: "Victoria Park",
  active: true,
  accessible: true,
  geohash: "gcpvn",
  contributors: ["jane"],
  created_at: "2026-01-01T10:00:00+00:00",
  updated_at: "2026-01-01T10:00:00+00:00",
  verified_at: null,
};
const updated = {
  ...created,
  name: "Victoria Park East",
  contributors: ["jane", "sam"],
  updated_at: "2026-02-01T10:00:00+00:00",
  verified_at: "2026-02-01T10:00:00+00:00",
};

/** The audit history of one loo: its creation, then a rename. */
const auditRows = [
  { id: 1n, record: created, old_record: null },
  { id: 2n, record: updated, old_record: created },
];

const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;

const getReports = async (query: string) => {
  const prisma = { $queryRaw: async () => auditRows } as unknown as PrismaClientInstance;
  const app = new Hono<{ Variables: AppVariables; Bindings: Env }>();
  app.use("*", async (c, next) => {
    c.set("looService", new LooService(prisma));
    await next();
  });
  app.route("/api/loos", loosRouter);
  const response = await app.fetch(
    new Request(`https://unit.test/api/loos/${LOO_ID}/reports${query}`),
    {} as Env,
    ctx,
  );
  expect(response.status).toBe(200);
  return (await response.json()) as { data: unknown[]; count: number };
};

describe("GET /api/loos/:id/reports and its documented component", () => {
  const schema = responseComponents.ReportListResponse;

  it("describes the default (summary) body", async () => {
    const body = await getReports("");
    expect(body.count).toBe(2);
    expect(schema.parse(body)).toEqual(body);
  });

  it("describes the hydrated body", async () => {
    const body = await getReports("?hydrate=true");
    expect(body.count).toBe(2);
    expect(body.data[1]).toHaveProperty("geohash", "gcpvn");
    // Parsing drops keys the schema does not list, so equality means it lists them all.
    expect(schema.parse(body)).toEqual(body);
  });
});
