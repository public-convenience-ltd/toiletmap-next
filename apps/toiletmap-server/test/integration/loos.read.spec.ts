import { randomBytes } from "node:crypto";
import {
  AdminAreaSchema,
  AreaListResponseSchema,
  CoordinatesSchema,
  LooListResponseSchema,
  LooResponseSchema,
  LooSearchResponseSchema,
  NearbyLooResponseSchema,
} from "@toiletmap/api-contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { getTestContext } from "./setup";
import { BLOCKED_SUB, REVOKED_ADMIN_SUB, useAuth0ManagementStub } from "./utils/auth0-management";
import { createFixtureFactory } from "./utils/fixtures";
import type {
  AreasBody,
  CompressedLoo,
  ErrorBody,
  ListBody,
  LooResponse,
  NearbyLooResponse,
  ReportResponse,
  ReportSummaryResponse,
  SearchBody,
} from "./utils/response-types";
import { bearer } from "./utils/session";
import { callApi, readContract, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();
const adminHeaders = () => bearer({ permissions: ["access:admin"] });

/*
 * The contract's schemas let readers ignore fields they do not know. The server is the
 * writer, so it must send exactly the contract: these copies refuse unknown fields, and
 * require `contributorsCount`, which readers default to 0 when it is missing.
 */
const strictParts = {
  area: AdminAreaSchema.strict().array(),
  location: CoordinatesSchema.strict().nullable(),
  contributorsCount: z.number().int().nonnegative(),
};
const StrictLooResponse = LooResponseSchema.extend(strictParts).strict();
const StrictNearbyLooResponse = NearbyLooResponseSchema.extend(strictParts).strict();
const contractIssues = (schema: z.ZodType, body: unknown) => schema.safeParse(body).error?.issues;

describe("Loo read endpoints", () => {
  describe("GET /api/loos/:id", () => {
    it("returns a persisted loo with area metadata", async () => {
      const { prisma } = getTestContext();
      const existingArea = await prisma.areas.findFirst();
      const loo = await fixtures.loos.create({
        areaId: existingArea?.id ?? undefined,
        location: { lat: 51.501, lng: -0.124 },
      });

      const response = await callApi(`/api/loos/${loo.id}`, { headers: bearer() });
      if (response.status !== 200) {
        console.log("DEBUG ERROR BODY:", await response.text());
      }
      expect(response.status).toBe(200);
      const body = await readJson<LooResponse>(response);
      expect(body.id).toBe(loo.id);
      expect(contractIssues(StrictLooResponse, body)).toBeUndefined();
      expect(
        contractIssues(StrictLooResponse, { ...body, contributorsCount: undefined }),
      ).toBeDefined();
      if (existingArea) {
        expect(Array.isArray(body.area)).toBe(true);
        expect(body.area.length).toBeGreaterThan(0);
      } else {
        expect(body.area).toEqual([]);
      }
      expect(body.location).toMatchObject({
        lat: expect.any(Number),
        lng: expect.any(Number),
      });
    });

    it("returns 404 when a loo is missing", async () => {
      const response = await callApi("/api/loos/ffffffffffffffffffffffff", {
        headers: bearer(),
      });
      expect(response.status).toBe(404);
      const body = await readJson<ErrorBody>(response);
      expect(body.message).toMatch(/not found/i);
    });

    it("allows unauthenticated requests", async () => {
      const loo = await fixtures.loos.create();
      const response = await callApi(`/api/loos/${loo.id}`);
      expect(response.status).toBe(200);
      const body = await readJson<LooResponse>(response);
      expect(body.id).toBe(loo.id);
    });
  });

  describe("GET /api/loos (ids)", () => {
    it("returns loos matching provided ids and preserves order", async () => {
      const first = await fixtures.loos.create();
      const second = await fixtures.loos.create();

      const response = await callApi(`/api/loos?ids=${first.id}&ids=${second.id}`, {
        headers: bearer(),
      });
      expect(response.status).toBe(200);
      const body = await readContract<ListBody<LooResponse>>(response, LooListResponseSchema);
      expect(body.count).toBe(2);
      expect(body.data.map((item: { id: string }) => item.id)).toEqual([first.id, second.id]);
    });

    it("rejects requests without ids", async () => {
      const response = await callApi("/api/loos", { headers: bearer() });
      expect(response.status).toBe(400);
      const body = await readJson<ErrorBody>(response);
      expect(body.message).toBe("Invalid ids query parameter");
      expect(body.issues).toBeDefined();
    });
  });

  describe("GET /api/loos/:id/reports", () => {
    it("returns audit history summaries and hydrated reports with contributor details redacted", async () => {
      const loo = await fixtures.loos.create({ notes: "Original notes" });
      await fixtures.loos.update(loo.id, { notes: "Updated notes", radar: true }, "reports-test");

      const summaryResponse = await callApi(`/api/loos/${loo.id}/reports`, {
        headers: bearer(),
      });
      expect(summaryResponse.status).toBe(200);
      const summary = await readJson<ListBody<ReportSummaryResponse>>(summaryResponse);
      expect(summary.count).toBeGreaterThan(0);
      expect(summary.data[0]).toMatchObject({
        id: expect.any(String),
      });
      expect(summary.data[0].contributor).toBeNull();
      expect(summary.data[0]).not.toHaveProperty("notes");
      // Without contributor names, caching is as before (no Cache-Control).
      expect(summaryResponse.headers.get("Cache-Control")).toBeNull();

      const hydratedResponse = await callApi(`/api/loos/${loo.id}/reports?hydrate=true`, {
        headers: bearer(),
      });
      expect(hydratedResponse.status).toBe(200);
      const hydrated = await readJson<ListBody<ReportResponse>>(hydratedResponse);
      expect(hydrated.data[0]).toHaveProperty("notes");
      expect(hydrated.data[0].contributor).toBeNull();
    });

    it("returns contributor details when the caller has the admin role", async () => {
      const loo = await fixtures.loos.create({ notes: "Original notes" });
      await fixtures.loos.update(loo.id, { notes: "Updated notes", radar: true }, "reports-test");

      const summaryResponse = await callApi(`/api/loos/${loo.id}/reports`, {
        headers: adminHeaders(),
      });
      expect(summaryResponse.status).toBe(200);
      const summary = await readJson<ListBody<ReportSummaryResponse>>(summaryResponse);
      const latestSummary = summary.data[summary.data.length - 1];
      expect(latestSummary.contributor).toBe("reports-test");
      // Contributor names: no cache may keep this copy.
      expect(summaryResponse.headers.get("Cache-Control")).toBe("no-store");

      const hydratedResponse = await callApi(`/api/loos/${loo.id}/reports?hydrate=true`, {
        headers: adminHeaders(),
      });
      expect(hydratedResponse.status).toBe(200);
      const hydrated = await readJson<ListBody<ReportResponse>>(hydratedResponse);
      const latestHydrated = hydrated.data[hydrated.data.length - 1];
      expect(latestHydrated.contributor).toBe("reports-test");
    });

    describe("with the Auth0 Management API configured", () => {
      useAuth0ManagementStub();

      const reportsAs = async (sub: string) => {
        const loo = await fixtures.loos.create({ notes: "Original notes" });
        await fixtures.loos.update(loo.id, { notes: "Updated notes" }, "reports-test");
        const { issueToken } = getTestContext();
        const response = await callApi(`/api/loos/${loo.id}/reports`, {
          headers: {
            Authorization: `Bearer ${issueToken({ sub, permissions: ["access:admin"] })}`,
          },
        });
        expect(response.status).toBe(200);
        const body = await readJson<ListBody<ReportSummaryResponse>>(response);
        return body.data[body.data.length - 1];
      };

      it("shows contributors to an admin Auth0 confirms", async () => {
        expect((await reportsAs("auth0|confirmed-admin")).contributor).toBe("reports-test");
      });

      it("redacts contributors when Auth0 has revoked access:admin, though the token claims it", async () => {
        expect((await reportsAs(REVOKED_ADMIN_SUB)).contributor).toBeNull();
      });

      it("redacts contributors for a blocked admin", async () => {
        expect((await reportsAs(BLOCKED_SUB)).contributor).toBeNull();
      });
    });

    it("returns reports in chronological ascending order with correct timestamps", async () => {
      // Create initial loo
      const loo = await fixtures.loos.create({
        notes: "First version",
        accessible: true,
      });

      // Wait a bit to ensure different timestamps
      await new Promise((resolve) => setTimeout(resolve, 50));

      // Make first update
      await fixtures.loos.update(loo.id, { notes: "Second version", radar: true }, "user-one");

      // Wait a bit to ensure different timestamps
      await new Promise((resolve) => setTimeout(resolve, 50));

      // Make second update
      await fixtures.loos.update(loo.id, { notes: "Third version", babyChange: true }, "user-two");

      // Fetch the loo to get its created_at and updated_at
      const looResponse = await callApi(`/api/loos/${loo.id}`, { headers: bearer() });
      const looData = await readJson<LooResponse>(looResponse);

      // Fetch reports
      const response = await callApi(`/api/loos/${loo.id}/reports?hydrate=true`, {
        headers: bearer(),
      });
      expect(response.status).toBe(200);
      const body = await readJson<ListBody<ReportResponse>>(response);

      // Should have 3 reports (initial creation + 2 updates)
      expect(body.count).toBe(3);
      expect(body.data).toHaveLength(3);

      // Verify chronological ordering (oldest first)
      const timestamps = body.data.map((r: { createdAt: string }) =>
        new Date(r.createdAt).getTime(),
      );
      expect(timestamps[0]).toBeLessThan(timestamps[1]);
      expect(timestamps[1]).toBeLessThan(timestamps[2]);

      // Verify report contents are in chronological order
      expect(body.data[0].notes).toBe("First version");
      expect(body.data[1].notes).toBe("Second version");
      expect(body.data[2].notes).toBe("Third version");

      // First report should use the loo's created_at
      expect(body.data[0].createdAt).toBe(looData.createdAt);

      // Subsequent reports should use their respective updated_at
      // (which for the last report matches the loo's current updated_at)
      expect(body.data[2].createdAt).toBe(looData.updatedAt);

      // Verify isSystemReport field is NOT present
      expect(body.data[0]).not.toHaveProperty("isSystemReport");
      expect(body.data[1]).not.toHaveProperty("isSystemReport");
      expect(body.data[2]).not.toHaveProperty("isSystemReport");

      // Verify diff information is present
      expect(body.data[0].diff).toBeTruthy();
      expect(body.data[1].diff).toBeTruthy();
      expect(body.data[2].diff).toBeTruthy();
    });

    it("orders reports by derived timestamps even when audit rows are out of order", async () => {
      const { prisma } = getTestContext();
      const loo = await fixtures.loos.create({
        notes: "Baseline version",
      });

      await fixtures.loos.update(loo.id, { notes: "Second version" }, "user-one");
      await fixtures.loos.update(loo.id, { notes: "Third version" }, "user-two");

      const versions = await prisma.record_version.findMany({
        where: { record: { path: ["id"], equals: loo.id } },
        orderBy: { ts: "asc" },
      });
      expect(versions.length).toBeGreaterThanOrEqual(3);

      const reversed = versions.slice().reverse();
      const baseTime = Date.now();
      for (const [index, version] of reversed.entries()) {
        await prisma.record_version.update({
          where: { id: version.id },
          data: { ts: new Date(baseTime + index * 1000) },
        });
      }

      const response = await callApi(`/api/loos/${loo.id}/reports?hydrate=true`, {
        headers: bearer(),
      });
      expect(response.status).toBe(200);
      const body = await readJson<ListBody<ReportResponse>>(response);

      const notesTimeline = body.data.map((report: { notes: string | null }) => report.notes);
      expect(notesTimeline).toEqual(["Baseline version", "Second version", "Third version"]);
    });

    it("includes name changes in the diff payload", async () => {
      const loo = await fixtures.loos.create({ name: "Original Name" });
      await fixtures.loos.update(loo.id, { name: "Updated Name" }, "name-tester");

      const response = await callApi(`/api/loos/${loo.id}/reports?hydrate=true`, {
        headers: bearer(),
      });
      expect(response.status).toBe(200);
      const body = await readJson<ListBody<ReportResponse>>(response);
      const latest = body.data[body.data.length - 1];

      expect(latest.diff).toBeTruthy();
      expect(latest.diff?.name).toEqual({
        previous: "Original Name",
        current: "Updated Name",
      });
    });

    it("hides only the exact legacy location marker, not any handle ending in -location", async () => {
      const { prisma } = getTestContext();
      const loo = await fixtures.loos.create({ notes: "Baseline" });
      // An ordinary edit by someone whose handle ends in "-location" stays visible.
      await fixtures.loos.update(loo.id, { notes: "Moved it" }, "eve-location");
      await fixtures.loos.update(loo.id, { notes: "Real edit" }, "alice");
      // The legacy app's setLooLocation: a separate row whose last contributor
      // is the previous one plus "-location".
      await prisma.$executeRaw`
        UPDATE toilets SET
          geography = ST_SetSRID(ST_MakePoint(-0.1, 51.5), 4326)::geography,
          contributors = array_append(contributors, concat(contributors[array_upper(contributors, 1)], '-location'))
        WHERE id = ${loo.id}
      `;

      const response = await callApi(`/api/loos/${loo.id}/reports?hydrate=true`, {
        headers: adminHeaders(),
      });
      expect(response.status).toBe(200);
      const body = await readJson<ListBody<ReportResponse>>(response);
      const contributors = body.data.map((report) => report.contributor);
      expect(contributors).toContain("eve-location");
      expect(contributors).toContain("alice");
      expect(contributors).not.toContain("alice-location");
    });

    it("ensures summary reports also don't include isSystemReport", async () => {
      const loo = await fixtures.loos.create({ notes: "Test" });
      await fixtures.loos.update(loo.id, { radar: true }, "test-user");

      const response = await callApi(`/api/loos/${loo.id}/reports`, { headers: bearer() });
      expect(response.status).toBe(200);
      const body = await readJson<ListBody<ReportSummaryResponse>>(response);

      expect(body.count).toBeGreaterThan(0);
      for (const report of body.data) {
        expect(report).not.toHaveProperty("isSystemReport");
      }
    });
  });

  describe("GET /api/loos/geohash/:geohash", () => {
    it("filters loos by geohash prefix and active flag", async () => {
      const sharedLocation = { lat: 51.504, lng: -0.11 };
      const activeLoo = await fixtures.loos.create({
        active: true,
        location: { ...sharedLocation },
      });
      const inactiveLoo = await fixtures.loos.create({
        active: false,
        location: { ...sharedLocation },
      });
      const prefix = activeLoo.geohash?.slice(0, 6);
      if (!prefix) {
        throw new Error("Fixture geohash was not generated");
      }

      const activeResponse = await callApi(`/api/loos/geohash/${prefix}?active=true`, {
        headers: bearer(),
      });
      expect(activeResponse.status).toBe(200);
      const activeBody = await readContract<ListBody<LooResponse>>(
        activeResponse,
        LooListResponseSchema,
      );
      expect(activeBody.data.map((row: { id: string }) => row.id)).toContain(activeLoo.id);

      const inactiveResponse = await callApi(`/api/loos/geohash/${prefix}?active=false`, {
        headers: bearer(),
      });
      expect(inactiveResponse.status).toBe(200);
      const inactiveBody = await readContract<ListBody<LooResponse>>(
        inactiveResponse,
        LooListResponseSchema,
      );
      expect(inactiveBody.data.map((row: { id: string }) => row.id)).toContain(inactiveLoo.id);
    });

    it("returns compressed data when compressed=true", async () => {
      const loo = await fixtures.loos.create({
        active: true,
        noPayment: true,
        allGender: true,
        automatic: false,
        accessible: false,
        babyChange: false,
        radar: false,
      });
      const prefix = loo.geohash?.slice(0, 6);
      if (!prefix) {
        throw new Error("Fixture geohash was not generated");
      }

      const response = await callApi(`/api/loos/geohash/${prefix}?compressed=true`, {
        headers: bearer(),
      });
      expect(response.status).toBe(200);
      const body = await readJson<ListBody<CompressedLoo>>(response);
      const item = body.data.find((row) => row[0] === loo.id);
      if (!item) throw new Error(`Loo ${loo.id} missing from compressed geohash response`);
      expect(Array.isArray(item)).toBe(true);
      expect(item).toHaveLength(3);

      const [id, geohash, filter] = item;
      expect(id).toBe(loo.id);
      expect(typeof geohash).toBe("string");
      expect(geohash).toBe(loo.geohash);

      // Check filter bitmask
      // NO_PAYMENT (1) | ALL_GENDER (2) = 3
      expect(filter).toBe(3);

      // Check cache header for long geohash (>3)
      expect(response.headers.get("Cache-Control")).toContain("public, max-age=0");

      // Verify cache hit
      const cachedResponse = await callApi(`/api/loos/geohash/${prefix}?compressed=true`, {
        headers: bearer(),
      });
      expect(cachedResponse.status).toBe(200);
      const cachedBody = await readJson<ListBody<CompressedLoo>>(cachedResponse);
      expect(cachedBody).toEqual(body);
    });

    it("uses longer cache duration for short geohashes with many results", async () => {
      // Create enough loos to trigger caching (>100)
      const loos = await Promise.all(
        Array.from({ length: 101 }).map(() =>
          fixtures.loos.create({ active: true, location: { lat: 51.5, lng: -0.1 } }),
        ),
      );
      const loo = loos[0];
      const shortPrefix = loo.geohash?.slice(0, 4);
      if (!shortPrefix) throw new Error("Fixture geohash was not generated");

      const response = await callApi(`/api/loos/geohash/${shortPrefix}`, {
        headers: bearer(),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toContain("public, max-age=3600");
    });

    it("does not cache responses with few results", async () => {
      const loo = await fixtures.loos.create({ active: true });
      const prefix = loo.geohash?.slice(0, 6);
      if (!prefix) throw new Error("Fixture geohash was not generated");

      const response = await callApi(`/api/loos/geohash/${prefix}`, {
        headers: bearer(),
      });
      expect(response.status).toBe(200);
      // Should have public max-age=0
      expect(response.headers.get("Cache-Control")).toContain("public, max-age=0");
    });
  });

  describe("GET /api/loos/proximity", () => {
    it("returns loos within the requested radius", async () => {
      const near = await fixtures.loos.create({
        location: { lat: 51.5, lng: -0.12 },
      });
      await fixtures.loos.create({
        location: { lat: 53.0, lng: -2.0 },
      });

      const response = await callApi("/api/loos/proximity?lat=51.5&lng=-0.12&radius=800", {
        headers: bearer(),
      });
      expect(response.status).toBe(200);
      const body = await readJson<ListBody<NearbyLooResponse>>(response);
      expect(body.data.some((entry: { id: string }) => entry.id === near.id)).toBe(true);
      expect(body.data.every((entry: { distance: number }) => entry.distance >= 0)).toBe(true);
      for (const entry of body.data) {
        expect(contractIssues(StrictNearbyLooResponse, entry)).toBeUndefined();
      }
    });

    it("validates query parameters", async () => {
      const response = await callApi("/api/loos/proximity?lat=foo&lng=bar", {
        headers: bearer(),
      });
      expect(response.status).toBe(400);
    });
  });

  describe("GET /api/loos/search", () => {
    it("supports pagination, sorting, and hasLocation filters", async () => {
      const suffix = Date.now().toString(36);
      const makeName = (label: string) => `${label} ${suffix}`;

      await fixtures.loos.create({
        name: makeName("Alpha Searchable"),
        location: { lat: 51.5, lng: -0.1 },
      });
      await fixtures.loos.create({
        name: makeName("Bravo Searchable"),
        location: { lat: 51.6, lng: -0.11 },
      });
      await fixtures.loos.create({
        name: makeName("Charlie Searchable"),
        location: { lat: 51.7, lng: -0.12 },
      });
      const noLocation = await fixtures.loos.create({
        name: makeName("Delta Searchable"),
        location: null,
      });

      const response = await callApi(
        `/api/loos/search?search=${suffix}&limit=2&page=1&sort=name-asc&hasLocation=true`,
        { headers: bearer() },
      );
      expect(response.status).toBe(200);
      const body = await readContract<SearchBody>(response, LooSearchResponseSchema);
      expect(body.page).toBe(1);
      expect(body.pageSize).toBe(2);
      expect(body.hasMore).toBe(true);
      expect(body.data.map((row) => row.name)).toEqual([
        makeName("Alpha Searchable"),
        makeName("Bravo Searchable"),
      ]);

      const noLocationResponse = await callApi(
        `/api/loos/search?search=${suffix}&hasLocation=false&limit=10&page=1`,
        { headers: bearer() },
      );
      const noLocationBody = await readJson<SearchBody>(noLocationResponse);
      expect(noLocationBody.data.map((row: { id: string }) => row.id)).toContain(noLocation.id);
    });

    it("rejects invalid pagination arguments", async () => {
      const response = await callApi("/api/loos/search?limit=5000&page=0", {
        headers: bearer(),
      });
      expect(response.status).toBe(400);
    });
  });
});

describe("GET /api/areas", () => {
  it("returns persisted areas with count metadata", async () => {
    const response = await callApi("/api/areas", { headers: bearer() });
    expect(response.status).toBe(200);

    const body = await readContract<AreasBody>(response, AreaListResponseSchema);
    expect(body).toMatchObject({
      count: expect.any(Number),
      data: expect.any(Array),
    });
    expect(body.count).toBe(body.data.length);
    if (body.count > 0) {
      expect(body.data[0]).toMatchObject({
        name: expect.anything(),
      });
    }
  });
});

/**
 * Every read that returns a full loo reports how many people contributed to
 * it, and none of them returns the contributors' names.
 */
describe("contributorsCount on loo reads", () => {
  it("counts contributors from /:id, ?ids=, /search and /proximity without naming them", async () => {
    const marker = `contributors-count-${randomBytes(4).toString("hex")}`;
    const first = `first-contributor-${randomBytes(4).toString("hex")}`;
    const second = `second-contributor-${randomBytes(4).toString("hex")}`;
    const location = { lat: 52.123, lng: -1.987 };
    const loo = await fixtures.loos.create({ name: marker, location, contributor: first });
    await fixtures.loos.update(loo.id, { notes: "updated" }, second);

    const read = async <T>(path: string): Promise<T> => {
      const response = await callApi(path);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain(first);
      expect(text).not.toContain(second);
      return JSON.parse(text) as T;
    };

    const byId = await read<LooResponse>(`/api/loos/${loo.id}`);
    expect(byId.contributorsCount).toBe(2);

    const byIds = await read<ListBody<LooResponse>>(`/api/loos?ids=${loo.id}`);
    expect(byIds.data.map((entry) => entry.contributorsCount)).toEqual([2]);

    const search = await read<SearchBody>(`/api/loos/search?search=${marker}`);
    expect(search.data.map((entry) => entry.contributorsCount)).toEqual([2]);

    const nearby = await read<ListBody<NearbyLooResponse>>(
      `/api/loos/proximity?lat=${location.lat}&lng=${location.lng}&radius=50`,
    );
    expect(nearby.data.find((entry) => entry.id === loo.id)?.contributorsCount).toBe(2);
  });
});
