import { readFileSync } from "node:fs";
import { QueuedChangeResponseSchema } from "@toiletmap/api-contract";
import { describe, expect, it } from "vitest";
import { LOO_ID_LENGTH } from "../../src/common/constants";
import { generateLooId } from "../../src/services/loo";
import { getPrismaClient, getTestContext } from "./setup";
import { cleanupManager } from "./utils/cleanup";
import { createFixtureFactory } from "./utils/fixtures";
import { type LegacyToiletRecord, legacyRecordToMutation } from "./utils/legacy-records";
import type {
  ErrorBody,
  FormattedFieldError,
  LooResponse,
  QueuedBody,
} from "./utils/response-types";
import { bearer, queuedBearer } from "./utils/session";
import { callApi, jsonRequest, readContract, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();

const authedJson = (method: string, body: unknown) => jsonRequest(method, body, bearer());

/** A signed-in caller whose writes are queued for moderation (see queuedBearer). */
const queuedJson = (method: string, body: unknown) => jsonRequest(method, body, queuedBearer());

/** A confirmed admin: ids are generated and PUT never creates, for admins too. */
const adminJson = (method: string, body: unknown) =>
  jsonRequest(method, body, bearer({ permissions: ["access:admin"] }));

describe("Loo mutation endpoints", () => {
  describe("POST /api/loos", () => {
    it("creates a loo with a generated id when none supplied", async () => {
      const payload = {
        name: "API Created Loo",
        location: { lat: 51.49, lng: -0.11 },
        accessible: true,
        openingTimes: null,
      };

      const response = await callApi("/api/loos", authedJson("POST", payload));
      expect(response.status).toBe(201);
      const body = await readJson<LooResponse>(response);
      expect(body.id).toHaveLength(LOO_ID_LENGTH);
      expect(body.name).toBe(payload.name);
      cleanupManager.trackLoo(body.id);
    });

    // Ids are generated: any id is refused, from every caller (see loos.write-guards.spec.ts).
    it.each([
      ["an admin", "an existing toilet's id", adminJson, null],
      ["a signed-in caller", "a malformed id", authedJson, () => "short-id"],
    ] as const)(
      "refuses a body from %s that carries %s, and writes nothing",
      async (_who, _what, request, makeId) => {
        const prisma = getPrismaClient();
        const existing = makeId ? null : await fixtures.loos.create({ name: "Keep me" });
        const before = existing
          ? await prisma.toilets.findUniqueOrThrow({ where: { id: existing.id } })
          : null;
        const id = existing?.id ?? makeId?.() ?? "";
        const since = new Date();

        const response = await callApi(
          "/api/loos",
          request("POST", { id, name: "Chosen id", location: { lat: 51.6, lng: -0.12 } }),
        );
        expect(response.status).toBe(400);
        const body = await readJson<ErrorBody<{ id?: FormattedFieldError }>>(response);
        expect(body.error).toBe("id_not_allowed");
        expect(body.issues?.id?._errors).toEqual(["id cannot be set"]);

        // Integration specs run one at a time, so any row since `since` is this request's.
        const created = await prisma.toilets.findMany({ where: { created_at: { gte: since } } });
        for (const row of created) cleanupManager.trackLoo(row.id);
        expect(created).toEqual([]);
        const queued = await prisma.pending_change.findMany({
          where: { submitted_at: { gte: since } },
        });
        for (const row of queued) cleanupManager.trackPendingChange(row.id);
        expect(queued).toEqual([]);
        if (before) {
          const after = await prisma.toilets.findUniqueOrThrow({ where: { id: before.id } });
          expect(after).toEqual(before);
        }
      },
    );

    it("queues a create from a caller whose writes are moderated for review (202)", async () => {
      const response = await callApi(
        "/api/loos",
        queuedJson("POST", {
          name: "Queued Loo",
          location: { lat: 51.4, lng: -0.1 },
        }),
      );
      expect(response.status).toBe(202);
      const body = (await readContract(response, QueuedChangeResponseSchema)) as QueuedBody;
      expect(body.queued).toBe(true);
      expect(typeof body.id).toBe("string");
      cleanupManager.trackPendingChange(body.id);
    });

    it("rejects invalid bearer tokens", async () => {
      const response = await callApi(
        "/api/loos",
        jsonRequest(
          "POST",
          { name: "Bad token", location: { lat: 51.4, lng: -0.1 } },
          { Authorization: "Bearer invalid-token" },
        ),
      );
      expect(response.status).toBe(401);
    });
  });

  describe("PUT /api/loos/:id", () => {
    it("updates an existing loo and returns 200", async () => {
      const existing = await fixtures.loos.create({
        notes: "Before update",
        name: "Keep this name",
        babyChange: true,
        paymentDetails: "50p",
      });
      const payload = {
        notes: "After update",
        radar: true,
        openingTimes: [
          ["09:00", "17:00"],
          ["09:00", "17:00"],
          ["09:00", "17:00"],
          ["09:00", "17:00"],
          ["09:00", "17:00"],
          [],
          [],
        ],
      };

      const response = await callApi(`/api/loos/${existing.id}`, authedJson("PUT", payload));
      expect(response.status).toBe(200);
      const body = await readJson<LooResponse>(response);
      expect(body.notes).toBe("After update");
      expect(body.radar).toBe(true);

      // Fields omitted from the payload are left untouched.
      expect(body.name).toBe("Keep this name");
      expect(body.babyChange).toBe(true);
      expect(body.paymentDetails).toBe("50p");
      expect(body.accessible).toBe(existing.accessible);
      expect(body.location).toEqual(existing.location);
    });

    it("queues an update from a caller whose writes are moderated for review (202)", async () => {
      const existing = await fixtures.loos.create();
      const response = await callApi(
        `/api/loos/${existing.id}`,
        queuedJson("PUT", { notes: "Queued update" }),
      );
      expect(response.status).toBe(202);
      const body = await readJson<QueuedBody>(response);
      expect(body.queued).toBe(true);
      cleanupManager.trackPendingChange(body.id);
    });

    it("validates request bodies", async () => {
      const id = generateLooId();
      const invalidPayload = {
        // opening times must contain 7 entries, so this should fail validation
        openingTimes: [["09:00", "17:00"]],
      };
      const response = await callApi(`/api/loos/${id}`, authedJson("PUT", invalidPayload));
      expect(response.status).toBe(400);
    });
  });

  describe("malformed JSON bodies", () => {
    const routes = [
      ["POST", () => "/api/loos"],
      ["PUT", (id: string) => `/api/loos/${id}`],
      ["POST", (id: string) => `/api/loos/${id}/report`],
      ["POST", (id: string) => `/api/loos/${id}/restore`],
    ] as const;
    // A caller who is not signed in is refused before the body is read
    // (loos.contributor-access.spec.ts).
    const callers = [
      ["queued for moderation", () => queuedBearer()],
      ["signed in", () => bearer()],
    ] as const;

    for (const [method, pathFor] of routes) {
      it.each(callers)(
        `${method} ${pathFor(":id")}: a 400 that changes nothing (%s)`,
        async (_label, auth) => {
          const prisma = getPrismaClient();
          const existing = await fixtures.loos.create();
          const before = await prisma.toilets.findUniqueOrThrow({ where: { id: existing.id } });
          const since = new Date();

          const response = await callApi(pathFor(existing.id), {
            method,
            headers: { "content-type": "application/json", ...auth() },
            body: '{"name":',
          });
          expect(response.status).toBe(400);
          expect(await readJson<ErrorBody>(response)).toEqual({
            message: "Malformed JSON in request body",
          });

          // Integration specs run one at a time, so any row since `since` is this request's.
          const queued = await prisma.pending_change.findMany({
            where: { submitted_at: { gte: since } },
          });
          for (const row of queued) cleanupManager.trackPendingChange(row.id);
          expect(queued).toEqual([]);
          const after = await prisma.toilets.findUniqueOrThrow({ where: { id: existing.id } });
          expect(after.updated_at).toEqual(before.updated_at);
        },
      );
    }
  });

  describe("bodies that are not sent as JSON", () => {
    const body = JSON.stringify({ name: "Not JSON", location: { lat: 51.4, lng: -0.1 } });

    it.each([
      ["queued for moderation", () => queuedBearer()],
      ["signed in", () => bearer()],
    ] as const)("POST /api/loos: a 415 that stores nothing (%s)", async (_label, auth) => {
      const prisma = getPrismaClient();
      const since = new Date();
      const response = await callApi("/api/loos", {
        method: "POST",
        headers: { "content-type": "text/plain", ...auth() },
        body,
      });
      expect(response.status).toBe(415);

      const queued = await prisma.pending_change.findMany({
        where: { submitted_at: { gte: since } },
      });
      for (const row of queued) cleanupManager.trackPendingChange(row.id);
      expect(queued).toEqual([]);
      const created = await prisma.toilets.findMany({ where: { created_at: { gte: since } } });
      for (const row of created) cleanupManager.trackLoo(row.id);
      expect(created).toEqual([]);
    });

    it("restore with no body at all still reaches the route", async () => {
      const existing = await fixtures.loos.create();
      const response = await callApi(`/api/loos/${existing.id}/restore`, {
        method: "POST",
        headers: bearer(),
      });
      // On the map already: the route's own answer, as before.
      expect(response.status).toBe(409);
      expect(await readJson<ErrorBody>(response)).toMatchObject({ error: "not_removed" });
    });
  });
});

/** Every record parses (test/unit/legacy-dataset.test.ts); a sample is written through the API. */
describe("Legacy dataset write coverage", () => {
  it("writes representative records to their toilets via the API without validation errors", async () => {
    const datasetPath = new URL(
      "../fixtures/legacy-dataset/toilets-2025-11-04.json",
      import.meta.url,
    );
    const toiletsDataset = JSON.parse(readFileSync(datasetPath, "utf-8")) as LegacyToiletRecord[];
    const sampleIndexes = [0, Math.floor(toiletsDataset.length / 2), toiletsDataset.length - 1];
    const { issueToken, prisma } = getTestContext();
    // An admin: legacy records carry `active` and `removalReason`.
    const token = issueToken({ permissions: ["access:admin"] });

    for (const index of sampleIndexes) {
      const record = toiletsDataset[index];
      const payload = legacyRecordToMutation(record);

      if (payload.areaId) {
        try {
          const existing = await prisma.areas.findUnique({
            where: { id: payload.areaId },
            select: { id: true },
          });
          await prisma.areas.upsert({
            where: { id: payload.areaId },
            update: {},
            create: {
              id: payload.areaId,
              name: `${payload.areaId}-integration`,
              type: record.areas?.type ?? "legacy",
              dataset_id: 99,
              version: 1,
              priority: index + 1,
            },
          });
          // Delete only the areas this test made.
          if (!existing) cleanupManager.trackArea(payload.areaId);
        } catch (error) {
          if (error instanceof Error && /permission denied/i.test(error.message)) {
            payload.areaId = null;
          } else {
            throw error;
          }
        }
      }

      // PUT never creates, so the toilet must exist first (some sample records are seeded).
      if (!(await prisma.toilets.findUnique({ where: { id: record.id }, select: { id: true } }))) {
        await fixtures.loos.create({ id: record.id });
      }

      const response = await callApi(
        `/api/loos/${record.id}`,
        jsonRequest("PUT", payload, { Authorization: `Bearer ${token}` }),
      );
      expect(response.status).toBe(200);
      cleanupManager.trackLoo(record.id);
    }
  }, 90_000);
});
