import { describe, expect, it } from "vitest";
import { responseComponents } from "../../src/docs/components";
import type { PrismaClientInstance } from "../../src/prisma";
import { loosRouter } from "../../src/routes/loos";
import { LooService } from "../../src/services/loo/loo.service";
import type { Env } from "../../src/types";
import { appWith, createTestExecutionContext } from "../helpers/worker";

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

const getReports = async (query: string) => {
  const prisma = { $queryRaw: async () => auditRows } as unknown as PrismaClientInstance;
  const app = appWith("/api/loos", loosRouter, { looService: new LooService(prisma) });
  const response = await app.fetch(
    new Request(`https://unit.test/api/loos/${LOO_ID}/reports${query}`),
    {} as Env,
    createTestExecutionContext(),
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
