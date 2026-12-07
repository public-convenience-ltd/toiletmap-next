import { describe, expect, it } from "vitest";
import { getTestContext } from "./setup";
import { BLOCKED_SUB, REVOKED_ADMIN_SUB, useAuth0ManagementStub } from "./utils/auth0-management";
import { createFixtureFactory } from "./utils/fixtures";
import type {
  CompressedLoo,
  ErrorBody,
  ListBody,
  LooMetricsResponse,
  LooResponse,
  NearbyLooResponse,
  PublicReportResponse,
  ReportResponse,
  ReportSummaryResponse,
  SearchBody,
} from "./utils/response-types";
import { callApi, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();
const adminHeaders = () => {
  const { issueToken } = getTestContext();
  return {
    Authorization: `Bearer ${issueToken({
      permissions: ["access:admin"],
    })}`,
  };
};

const authHeaders = () => {
  const { issueToken } = getTestContext();
  return {
    Authorization: `Bearer ${issueToken()}`,
  };
};

describe("Loo read endpoints", () => {
  describe("GET /api/loos/:id", () => {
    it("returns a persisted loo with area metadata", async () => {
      const { prisma } = getTestContext();
      const existingArea = await prisma.areas.findFirst();
      const loo = await fixtures.loos.create({
        areaId: existingArea?.id ?? undefined,
        location: { lat: 51.501, lng: -0.124 },
      });

      const response = await callApi(`/api/loos/${loo.id}`, { headers: authHeaders() });
      if (response.status !== 200) {
        console.log("DEBUG ERROR BODY:", await response.text());
      }
      expect(response.status).toBe(200);
      const body = await readJson<LooResponse>(response);
      expect(body.id).toBe(loo.id);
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
        headers: authHeaders(),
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
        headers: authHeaders(),
      });
      expect(response.status).toBe(200);
      const body = await readJson<ListBody<LooResponse>>(response);
      expect(body.count).toBe(2);
      expect(body.data.map((item: { id: string }) => item.id)).toEqual([first.id, second.id]);
    });

    it("rejects requests without ids", async () => {
      const response = await callApi("/api/loos", { headers: authHeaders() });
      expect(response.status).toBe(400);
      const body = await readJson<ErrorBody>(response);
      expect(body.message).toBe("Invalid ids query parameter");
      expect(body.issues).toBeDefined();
    });
  });

  describe("GET /api/loos/:id/reports", () => {
    it("shows non-admins which fields changed, with no values or contributors", async () => {
      const loo = await fixtures.loos.create({ notes: "Original notes" });
      await fixtures.loos.upsert(loo.id, { notes: "Updated notes", radar: true }, "reports-test");

      for (const query of ["", "?hydrate=true"]) {
        for (const headers of [authHeaders(), {}]) {
          const response = await callApi(`/api/loos/${loo.id}/reports${query}`, { headers });
          expect(response.status).toBe(200);
          const text = await response.text();
          expect(text).not.toContain("Updated notes");
          expect(text).not.toContain("Original notes");
          expect(text).not.toContain("reports-test");

          const body = JSON.parse(text) as ListBody<PublicReportResponse>;
          expect(body.count).toBeGreaterThan(1);
          const latest = body.data[body.data.length - 1];
          expect(latest).toEqual({
            id: expect.any(String),
            contributor: null,
            createdAt: expect.any(String),
            changedFields: expect.arrayContaining(["notes", "radar"]),
          });
          expect(latest.changedFields).not.toContain("name");
        }
      }
    });

    it("returns contributor details when the caller has the admin role", async () => {
      const loo = await fixtures.loos.create({ notes: "Original notes" });
      await fixtures.loos.upsert(loo.id, { notes: "Updated notes", radar: true }, "reports-test");

      const summaryResponse = await callApi(`/api/loos/${loo.id}/reports`, {
        headers: adminHeaders(),
      });
      expect(summaryResponse.status).toBe(200);
      const summary = await readJson<ListBody<ReportSummaryResponse>>(summaryResponse);
      const latestSummary = summary.data[summary.data.length - 1];
      expect(latestSummary.contributor).toBe("reports-test");
      expect(latestSummary.diff).toMatchObject({
        notes: { previous: "Original notes", current: "Updated notes" },
      });

      const hydratedResponse = await callApi(`/api/loos/${loo.id}/reports?hydrate=true`, {
        headers: adminHeaders(),
      });
      expect(hydratedResponse.status).toBe(200);
      const hydrated = await readJson<ListBody<ReportResponse>>(hydratedResponse);
      const latestHydrated = hydrated.data[hydrated.data.length - 1];
      expect(latestHydrated.contributor).toBe("reports-test");
      expect(latestHydrated.notes).toBe("Updated notes");
    });

    describe("with the Auth0 Management API configured", () => {
      useAuth0ManagementStub();

      const reportsAs = async (sub: string) => {
        const loo = await fixtures.loos.create({ notes: "Original notes" });
        await fixtures.loos.upsert(loo.id, { notes: "Updated notes" }, "reports-test");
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
      await fixtures.loos.upsert(loo.id, { notes: "Second version", radar: true }, "user-one");

      // Wait a bit to ensure different timestamps
      await new Promise((resolve) => setTimeout(resolve, 50));

      // Make second update
      await fixtures.loos.upsert(loo.id, { notes: "Third version", babyChange: true }, "user-two");

      // Fetch the loo to get its created_at and updated_at
      const looResponse = await callApi(`/api/loos/${loo.id}`, { headers: authHeaders() });
      const looData = await readJson<LooResponse>(looResponse);

      // Fetch reports
      const response = await callApi(`/api/loos/${loo.id}/reports?hydrate=true`, {
        headers: adminHeaders(),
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

      await fixtures.loos.upsert(loo.id, { notes: "Second version" }, "user-one");
      await fixtures.loos.upsert(loo.id, { notes: "Third version" }, "user-two");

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
        headers: adminHeaders(),
      });
      expect(response.status).toBe(200);
      const body = await readJson<ListBody<ReportResponse>>(response);

      const notesTimeline = body.data.map((report: { notes: string | null }) => report.notes);
      expect(notesTimeline).toEqual(["Baseline version", "Second version", "Third version"]);
    });

    it("includes name changes in the diff payload", async () => {
      const loo = await fixtures.loos.create({ name: "Original Name" });
      await fixtures.loos.upsert(loo.id, { name: "Updated Name" }, "name-tester");

      const response = await callApi(`/api/loos/${loo.id}/reports?hydrate=true`, {
        headers: adminHeaders(),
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
      await fixtures.loos.upsert(loo.id, { notes: "Moved it" }, "eve-location");
      await fixtures.loos.upsert(loo.id, { notes: "Real edit" }, "alice");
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
      await fixtures.loos.upsert(loo.id, { radar: true }, "test-user");

      const response = await callApi(`/api/loos/${loo.id}/reports`, { headers: authHeaders() });
      expect(response.status).toBe(200);
      const body = await readJson<ListBody<ReportSummaryResponse>>(response);

      expect(body.count).toBeGreaterThan(0);
      for (const report of body.data) {
        expect(report).not.toHaveProperty("isSystemReport");
      }
    });
  });

  describe("removalReason is admin-only", () => {
    const REASON = "read-spec private removal reason";

    /** A removed loo with a reason, somewhere nobody else uses (proximity is cached per URL). */
    const removedLoo = () =>
      fixtures.loos.create({
        active: false,
        removalReason: REASON,
        location: { lat: 57 + Math.random(), lng: -4 - Math.random() },
      });

    it("is left out of every public read, for anyone but an admin", async () => {
      const loo = await removedLoo();
      const { lat, lng } = loo.location ?? { lat: 0, lng: 0 };
      const paths = [
        `/api/loos/${loo.id}`,
        `/api/loos?ids=${loo.id}`,
        `/api/loos/geohash/${loo.geohash?.slice(0, 6)}?active=any`,
        `/api/loos/geohash/${loo.geohash?.slice(0, 6)}?active=any&summary=true`,
        `/api/loos/proximity?lat=${lat}&lng=${lng}&radius=50&includeInactive=true`,
        `/api/loos/search?active=false&search=${loo.id}`,
        `/api/loos/${loo.id}/reports`,
        `/api/loos/${loo.id}/reports?hydrate=true`,
      ];
      for (const path of paths) {
        for (const headers of [authHeaders(), {}]) {
          const response = await callApi(path, { headers });
          expect(response.status, path).toBe(200);
          const text = await response.text();
          if (!path.includes("/reports")) expect(text, path).toContain(loo.id);
          expect(text, path).not.toContain(REASON);
          // As a key; history may name it as a changed field.
          expect(text, path).not.toContain('"removalReason":');
        }
      }
    });

    it("is returned to an admin by /:id, ?ids= and /reports", async () => {
      const loo = await removedLoo();

      const detail = await readJson<LooResponse>(
        await callApi(`/api/loos/${loo.id}`, { headers: adminHeaders() }),
      );
      expect(detail.removalReason).toBe(REASON);
      expect(detail.removalCategory).toBeNull();

      const byIds = await readJson<ListBody<LooResponse>>(
        await callApi(`/api/loos?ids=${loo.id}`, { headers: adminHeaders() }),
      );
      expect(byIds.data[0]?.removalReason).toBe(REASON);

      const reports = await readJson<ListBody<ReportResponse>>(
        await callApi(`/api/loos/${loo.id}/reports?hydrate=true`, { headers: adminHeaders() }),
      );
      expect(reports.data.at(-1)?.removalReason).toBe(REASON);
    });

    it("gives /:id a different ETag with and without it", async () => {
      const loo = await removedLoo();
      const publicTag = (await callApi(`/api/loos/${loo.id}`)).headers.get("ETag");
      const adminTag = (
        await callApi(`/api/loos/${loo.id}`, { headers: adminHeaders() })
      ).headers.get("ETag");
      expect(publicTag).toBeTruthy();
      expect(adminTag).not.toBe(publicTag);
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
        headers: authHeaders(),
      });
      expect(activeResponse.status).toBe(200);
      const activeBody = await readJson<ListBody<LooResponse>>(activeResponse);
      expect(activeBody.data.map((row: { id: string }) => row.id)).toContain(activeLoo.id);

      const inactiveResponse = await callApi(`/api/loos/geohash/${prefix}?active=false`, {
        headers: authHeaders(),
      });
      expect(inactiveResponse.status).toBe(200);
      const inactiveBody = await readJson<ListBody<LooResponse>>(inactiveResponse);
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
        headers: authHeaders(),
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
        headers: authHeaders(),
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
        headers: authHeaders(),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toContain("public, max-age=3600");
    });

    it("refuses LIKE wildcards, non-base32 characters, short prefixes and unknown parameters", async () => {
      for (const path of [
        "/api/loos/geohash/gcp%25",
        "/api/loos/geohash/gcp_",
        "/api/loos/geohash/%25%25%25%25",
        "/api/loos/geohash/gcp",
        "/api/loos/geohash/gcpa",
        "/api/loos/geohash/gcpv?cachebust=1",
      ]) {
        expect((await callApi(path)).status, path).toBe(400);
      }
    });

    it("does not cache responses with few results", async () => {
      const loo = await fixtures.loos.create({ active: true });
      const prefix = loo.geohash?.slice(0, 6);
      if (!prefix) throw new Error("Fixture geohash was not generated");

      const response = await callApi(`/api/loos/geohash/${prefix}`, {
        headers: authHeaders(),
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
        headers: authHeaders(),
      });
      expect(response.status).toBe(200);
      const body = await readJson<ListBody<NearbyLooResponse>>(response);
      expect(body.data.some((entry: { id: string }) => entry.id === near.id)).toBe(true);
      expect(body.data.every((entry: { distance: number }) => entry.distance >= 0)).toBe(true);
    });

    it("validates query parameters", async () => {
      const response = await callApi("/api/loos/proximity?lat=foo&lng=bar", {
        headers: authHeaders(),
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
        { headers: authHeaders() },
      );
      expect(response.status).toBe(200);
      const body = await readJson<SearchBody>(response);
      expect(body.page).toBe(1);
      expect(body.pageSize).toBe(2);
      expect(body.hasMore).toBe(true);
      expect(body.data.map((row) => row.name)).toEqual([
        makeName("Alpha Searchable"),
        makeName("Bravo Searchable"),
      ]);

      const noLocationResponse = await callApi(
        `/api/loos/search?search=${suffix}&hasLocation=false&limit=10&page=1`,
        { headers: authHeaders() },
      );
      const noLocationBody = await readJson<SearchBody>(noLocationResponse);
      expect(noLocationBody.data.map((row: { id: string }) => row.id)).toContain(noLocation.id);
    });

    it("rejects invalid pagination arguments", async () => {
      const response = await callApi("/api/loos/search?limit=5000&page=0", {
        headers: authHeaders(),
      });
      expect(response.status).toBe(400);
    });
  });

  describe("GET /api/loos/metrics", () => {
    it("summarises filtered counts", async () => {
      const marker = `metrics-${Date.now()}`;
      await fixtures.loos.create({
        active: true,
        accessible: true,
        babyChange: true,
        radar: true,
        noPayment: true,
        notes: marker,
      });
      await fixtures.loos.create({
        active: false,
        accessible: false,
        babyChange: false,
        radar: false,
        noPayment: false,
        notes: marker,
      });

      const response = await callApi(
        `/api/loos/metrics?active=true&search=${encodeURIComponent(marker)}`,
        { headers: authHeaders() },
      );
      expect(response.status).toBe(200);
      const body = await readJson<LooMetricsResponse>(response);
      expect(body.totals.filtered).toBe(1);
      expect(body.totals.accessible).toBe(1);
      expect(body.totals.babyChange).toBe(1);
      expect(body.totals.radar).toBe(1);
      expect(body.totals.freeAccess).toBe(1);
      expect(Array.isArray(body.areas)).toBe(true);
    });

    it("respects the recentWindowDays override", async () => {
      const response = await callApi("/api/loos/metrics?recentWindowDays=5", {
        headers: authHeaders(),
      });
      if (response.status !== 200) {
        console.error("DEBUG METRICS ERROR:", await response.text());
      }
      expect(response.status).toBe(200);
      const body = await readJson<LooMetricsResponse>(response);
      expect(body.recentWindowDays).toBe(5);
    });
  });
});
