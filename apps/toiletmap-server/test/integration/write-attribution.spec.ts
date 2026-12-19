/**
 * The Auth0 sub behind every write, so one account's changes can be found and
 * reverted (migration 20261125000000_write_attribution.sql):
 * - every direct write path stores the caller's sub in toilets.updated_by_sub
 *   (create, PUT update, report, restore, verify), NULL for a verify from a
 *   caller who is not signed in, and each record_version snapshot carries it;
 * - queued changes keep the submitter's sub in pending_change.submitter_sub,
 *   and approval stores the submitter's sub, never the moderator's;
 * - approval credits the submitter's contributor name, never the moderator's
 *   name; a change with no submitter (sent before an account was needed) is
 *   credited to "Anonymous" and stores NULL;
 * - a legacy-app write (toiletmap_web, no `toiletmap.actor_sub` setting)
 *   stores NULL, even after a new-app write, and still works;
 * - the sub never appears in a public response, GraphQL or the export.
 */
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { __adminRoleTestUtils } from "../../src/auth/auth0-lookups";
import { createPrismaClient, type PrismaClientInstance } from "../../src/prisma";
import { buildJson, toExportToilet } from "../../src/services/export/format";
import { LooService } from "../../src/services/loo";
import { UNNAMED_CONTRIBUTOR_LABEL } from "../../src/services/loo/mappers";
import { getPrismaClient, getTestContext } from "./setup";
import { BLOCKED_SUB, useAuth0ManagementStub } from "./utils/auth0-management";
import { cleanupManager } from "./utils/cleanup";
import { getTestDatabaseUrl } from "./utils/env";
import { createFixtureFactory } from "./utils/fixtures";
import type { QueuedBody, SavedLooBody } from "./utils/response-types";
import { bearer, queuedBearer, sessionHeaders } from "./utils/session";
import { callApi, jsonRequest, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();

const bearerFor = (sub: string, permissions: string[] = []) => bearer({ sub, permissions });

/** A distinctive sub per test, so a leak is easy to search for. */
const uniqueSub = () => `auth0|attribution-${randomBytes(6).toString("hex")}`;

const updatedBySub = async (id: string): Promise<string | null | undefined> => {
  const [row] = await getPrismaClient().$queryRaw<{ updated_by_sub: string | null }[]>`
    SELECT updated_by_sub FROM public.toilets WHERE id = ${id}
  `;
  return row?.updated_by_sub;
};

/** updated_by_sub of each audit snapshot of a loo, oldest first. */
const snapshotSubs = async (id: string): Promise<Array<string | null>> => {
  const rows = await getPrismaClient().$queryRaw<{ sub: string | null }[]>`
    SELECT record->>'updated_by_sub' AS sub
    FROM audit.record_version
    WHERE record->>'id' = ${id}
    ORDER BY ts, id
  `;
  return rows.map((row) => row.sub);
};

const LONDON = { lat: 51.5072, lng: -0.1276 };

describe("direct writes store the caller's sub", () => {
  it("on create, PUT update, report, restore and verify", async () => {
    const creator = uniqueSub();
    const created = await callApi(
      "/api/loos",
      jsonRequest("POST", { name: "Attributed", location: LONDON }, bearerFor(creator)),
    );
    expect(created.status).toBe(201);
    const { id } = await readJson<SavedLooBody>(created);
    cleanupManager.trackLoo(id);
    expect(await updatedBySub(id)).toBe(creator);

    const editor = uniqueSub();
    const edited = await callApi(
      `/api/loos/${id}`,
      jsonRequest("PUT", { notes: "Edited" }, bearerFor(editor)),
    );
    expect(edited.status).toBe(200);
    expect(await updatedBySub(id)).toBe(editor);

    const reporter = uniqueSub();
    const reported = await callApi(
      `/api/loos/${id}/report`,
      jsonRequest("POST", { reason: "not_public" }, bearerFor(reporter)),
    );
    expect(reported.status).toBe(200);
    expect(await updatedBySub(id)).toBe(reporter);

    const restorer = uniqueSub();
    const restored = await callApi(
      `/api/loos/${id}/restore`,
      jsonRequest("POST", {}, bearerFor(restorer)),
    );
    expect(restored.status).toBe(200);
    expect(await updatedBySub(id)).toBe(restorer);

    const verifier = uniqueSub();
    const verified = await callApi(`/api/loos/${id}/verify`, {
      method: "POST",
      headers: bearerFor(verifier),
    });
    expect(verified.status).toBe(200);
    expect(await updatedBySub(id)).toBe(verifier);

    // History records who made each change.
    expect(await snapshotSubs(id)).toEqual([creator, editor, reporter, restorer, verifier]);
  });

  it("stores NULL for an anonymous verify", async () => {
    const loo = await fixtures.loos.create();
    await callApi(
      `/api/loos/${loo.id}`,
      jsonRequest("PUT", { notes: "x" }, bearerFor(uniqueSub())),
    );
    const verified = await callApi(`/api/loos/${loo.id}/verify`, { method: "POST" });
    expect(verified.status).toBe(200);
    expect(await updatedBySub(loo.id)).toBeNull();
  });
});

describe("queued changes: approval credits the submitter's sub", () => {
  const moderator = {
    sub: "auth0|attribution-moderator",
    permissions: ["access:admin"],
    profile: { name: "Attribution Moderator" },
  };

  const approve = async (pendingId: string) => {
    const response = await callApi(`/admin/pending/${pendingId}/approve`, {
      method: "POST",
      headers: sessionHeaders(moderator),
    });
    expect(response.headers.get("location")).toBe("/admin/pending?notice=approved");
  };

  it("records the sub of a trusted large move and stores it on approval", async () => {
    const mover = uniqueSub();
    const loo = await fixtures.loos.create({ location: LONDON });
    const queued = await callApi(
      `/api/loos/${loo.id}`,
      jsonRequest(
        "PUT",
        { location: { lat: LONDON.lat + 0.01, lng: LONDON.lng } },
        bearerFor(mover),
      ),
    );
    expect(queued.status).toBe(202);
    const { id: pendingId } = await readJson<QueuedBody>(queued);
    cleanupManager.trackPendingChange(pendingId);
    const pending = await getPrismaClient().pending_change.findUnique({ where: { id: pendingId } });
    expect(pending?.submitter_sub).toBe(mover);

    await approve(pendingId);
    expect(await updatedBySub(loo.id)).toBe(mover);
    expect(await updatedBySub(loo.id)).not.toBe(moderator.sub);
  });

  it("stores NULL, not the moderator's sub, for an approved change with no submitter", async () => {
    const loo = await fixtures.loos.create({ notes: "Before" });
    await callApi(
      `/api/loos/${loo.id}`,
      jsonRequest("PUT", { notes: "Signed" }, bearerFor(uniqueSub())),
    );
    expect(await updatedBySub(loo.id)).not.toBeNull();

    // Queued before an account was needed: no submitter, only an IP.
    const { id: pendingId } = await fixtures.pendingChanges.create({
      type: "update",
      loo_id: loo.id,
      payload: { notes: "Anon" },
      ip: "198.51.100.20",
    });

    await approve(pendingId);
    expect(await updatedBySub(loo.id)).toBeNull();
  });

  describe("credits the submitter's name, never the moderator's", () => {
    const contributorsOf = async (id: string) =>
      (await getPrismaClient().toilets.findUnique({ where: { id } }))?.contributors ?? [];

    const queue = async (path: string, method: "POST" | "PUT", body: object, headers = {}) => {
      const response = await callApi(path, jsonRequest(method, body, headers));
      expect(response.status).toBe(202);
      const { id } = await readJson<QueuedBody>(response);
      cleanupManager.trackPendingChange(id);
      return id;
    };

    /** Admin history's contributor names for a loo, oldest first. */
    const historyNames = async (id: string) => {
      const reports = await callApi(`/api/loos/${id}/reports?hydrate=true`, {
        headers: bearerFor(uniqueSub(), ["access:admin"]),
      });
      const { data } = await readJson<{ data: Array<{ contributor: string }> }>(reports);
      return data.map((report) => report.contributor);
    };

    it("credits a queued edit, removal and restoral to the submitter", async () => {
      const loo = await fixtures.loos.create({ notes: "Before" });
      const submitter = `attribution-${randomBytes(6).toString("hex")}@clients`;
      const headers = queuedBearer(submitter, { app_metadata: { nickname: "queued-contributor" } });

      await approve(await queue(`/api/loos/${loo.id}`, "PUT", { notes: "Queued edit" }, headers));
      expect((await contributorsOf(loo.id)).at(-1)).toBe("queued-contributor");
      expect(await updatedBySub(loo.id)).toBe(submitter);

      await approve(
        await queue(`/api/loos/${loo.id}/report`, "POST", { reason: "not_public" }, headers),
      );
      expect((await contributorsOf(loo.id)).at(-1)).toBe("queued-contributor");

      await approve(await queue(`/api/loos/${loo.id}/restore`, "POST", {}, headers));
      const contributors = await contributorsOf(loo.id);
      const credited = ["queued-contributor", "queued-contributor", "queued-contributor"];
      expect(contributors.slice(-3)).toEqual(credited);
      expect(contributors).not.toContain(moderator.profile.name);
      expect(await updatedBySub(loo.id)).toBe(submitter);

      // Admin history names the submitter, not the moderator.
      const names = await historyNames(loo.id);
      expect(names.slice(-3)).toEqual(credited);
      expect(names).not.toContain(moderator.profile.name);
    });

    // Changes queued before an account was needed have no submitter, only an IP.
    it("credits an edit, removal and restoral with no submitter to Anonymous", async () => {
      const loo = await fixtures.loos.create({ notes: "Before" });
      const seedOld = async (type: "update" | "remove" | "restore", payload: object) =>
        (
          await fixtures.pendingChanges.create({
            type,
            loo_id: loo.id,
            payload,
            ip: "198.51.100.21",
          })
        ).id;

      await approve(await seedOld("update", { notes: "Anon edit" }));
      expect((await contributorsOf(loo.id)).at(-1)).toBe("Anonymous");
      expect(await updatedBySub(loo.id)).toBeNull();

      await approve(await seedOld("remove", { reason: "not_public" }));
      expect((await contributorsOf(loo.id)).at(-1)).toBe("Anonymous");

      await approve(await seedOld("restore", {}));
      const contributors = await contributorsOf(loo.id);
      expect(contributors.slice(-3)).toEqual(["Anonymous", "Anonymous", "Anonymous"]);
      expect(contributors).not.toContain(moderator.profile.name);

      const names = await historyNames(loo.id);
      expect(names.slice(-3)).toEqual(["Anonymous", "Anonymous", "Anonymous"]);
      expect(names).not.toContain(moderator.profile.name);
    });

    it("credits a create with no submitter to Anonymous", async () => {
      const name = `Anon create ${randomBytes(4).toString("hex")}`;
      // Queued before an account was needed.
      const { id: pendingId } = await fixtures.pendingChanges.create({
        type: "create",
        loo_id: null,
        payload: { name, location: LONDON },
        ip: "198.51.100.22",
      });
      await approve(pendingId);
      const [row] = await getPrismaClient().$queryRaw<
        { id: string; contributors: string[]; updated_by_sub: string | null }[]
      >`SELECT id, contributors, updated_by_sub FROM public.toilets WHERE name = ${name}`;
      if (!row) throw new Error("approved create not found");
      cleanupManager.trackLoo(row.id);
      expect(row.contributors).toEqual(["Anonymous"]);
      expect(row.updated_by_sub).toBeNull();
    });

    it("credits a signed-in submitter's queued change to their contributor name", async () => {
      const mover = uniqueSub();
      const loo = await fixtures.loos.create({ location: LONDON });
      const token = getTestContext().issueToken({
        sub: mover,
        app_metadata: { nickname: "queued-mover" },
      });
      await approve(
        await queue(
          `/api/loos/${loo.id}`,
          "PUT",
          { location: { lat: LONDON.lat + 0.01, lng: LONDON.lng } },
          { Authorization: `Bearer ${token}` },
        ),
      );
      expect((await contributorsOf(loo.id)).at(-1)).toBe("queued-mover");
      expect(await updatedBySub(loo.id)).toBe(mover);
    });
  });

  describe("with Auth0 Management (blocked submitters)", () => {
    useAuth0ManagementStub();

    it("credits a blocked submitter's create, report and restore to their sub", async () => {
      const name = `Blocked create ${randomBytes(4).toString("hex")}`;
      const created = await callApi(
        "/api/loos",
        jsonRequest("POST", { name, location: LONDON }, bearerFor(BLOCKED_SUB)),
      );
      expect(created.status).toBe(202);
      const { id: createId } = await readJson<QueuedBody>(created);
      cleanupManager.trackPendingChange(createId);
      expect(
        (await getPrismaClient().pending_change.findUnique({ where: { id: createId } }))
          ?.submitter_sub,
      ).toBe(BLOCKED_SUB);

      await approve(createId);
      const [row] = await getPrismaClient().$queryRaw<{ id: string; updated_by_sub: string }[]>`
        SELECT id, updated_by_sub FROM public.toilets WHERE name = ${name}
      `;
      if (!row) throw new Error("approved create not found");
      cleanupManager.trackLoo(row.id);
      expect(row.updated_by_sub).toBe(BLOCKED_SUB);

      const loo = await fixtures.loos.create();
      const removal = await callApi(
        `/api/loos/${loo.id}/report`,
        jsonRequest("POST", { reason: "does_not_exist" }, bearerFor(BLOCKED_SUB)),
      );
      expect(removal.status).toBe(202);
      const { id: removalId } = await readJson<QueuedBody>(removal);
      cleanupManager.trackPendingChange(removalId);
      await approve(removalId);
      expect(await updatedBySub(loo.id)).toBe(BLOCKED_SUB);

      const restoral = await callApi(
        `/api/loos/${loo.id}/restore`,
        jsonRequest("POST", {}, bearerFor(BLOCKED_SUB)),
      );
      expect(restoral.status).toBe(202);
      const { id: restoreId } = await readJson<QueuedBody>(restoral);
      cleanupManager.trackPendingChange(restoreId);
      // Make the next write's attribution distinguishable from the last.
      await getPrismaClient()
        .$executeRaw`UPDATE public.toilets SET notes = 'x' WHERE id = ${loo.id}`;
      expect(await updatedBySub(loo.id)).toBeNull();
      await approve(restoreId);
      expect(await updatedBySub(loo.id)).toBe(BLOCKED_SUB);
    });
  });
});

describe("legacy-app writes (toiletmap_web, no actor setting)", () => {
  let web: PrismaClientInstance;

  beforeAll(() => {
    const url = new URL(getTestDatabaseUrl());
    url.username = "toiletmap_web";
    url.password = "toiletmap_web";
    web = createPrismaClient(url.toString());
  });

  afterAll(async () => {
    await web.$disconnect();
  });

  it("insert and update as before, store NULL, and fire the audit and area triggers", async () => {
    const id = randomBytes(12).toString("hex");
    cleanupManager.trackLoo(id);
    const point = JSON.stringify({ type: "Point", coordinates: [LONDON.lng, LONDON.lat] });

    // The legacy app's insert and its update with contributors appended.
    await web.$executeRaw`
      INSERT INTO toilets (id, created_at, updated_at, contributors, name, active, geography)
      VALUES (${id}, now(), now(), ARRAY['legacy-user'], 'Legacy insert', true,
              ST_GeomFromGeoJSON(${point}))
    `;
    expect(await updatedBySub(id)).toBeNull();

    // A new-app write, then a legacy update: the legacy write must not
    // inherit the previous writer's sub.
    const appSub = uniqueSub();
    const edited = await callApi(
      `/api/loos/${id}`,
      jsonRequest("PUT", { notes: "From the new app" }, bearerFor(appSub)),
    );
    expect(edited.status).toBe(200);
    expect(await updatedBySub(id)).toBe(appSub);

    const updated = await web.$executeRaw`
      UPDATE toilets
      SET notes = 'From legacy', updated_at = now(),
          contributors = array_append(contributors, 'legacy-user')
      WHERE id = ${id}
    `;
    expect(updated).toBe(1);
    expect(await updatedBySub(id)).toBeNull();

    const [row] = await getPrismaClient().$queryRaw<{ area_id: string | null; geohash: string }[]>`
      SELECT area_id, geohash FROM public.toilets WHERE id = ${id}
    `;
    expect(row?.geohash).toMatch(/^gcpv/);
    expect(await snapshotSubs(id)).toEqual([null, appSub, null]);
  });
});

describe("the sub is never published", () => {
  it("is absent from REST, history, GraphQL and the dataset export", async () => {
    const sub = uniqueSub();
    const name = `Private sub ${randomBytes(4).toString("hex")}`;
    const created = await callApi(
      "/api/loos",
      jsonRequest("POST", { name, location: LONDON }, bearerFor(sub)),
    );
    expect(created.status).toBe(201);
    const createdText = await created.text();
    const { id, geohash } = JSON.parse(createdText) as SavedLooBody;
    cleanupManager.trackLoo(id);
    await callApi(`/api/loos/${id}`, jsonRequest("PUT", { notes: "Second" }, bearerFor(sub)));
    expect(await updatedBySub(id)).toBe(sub);

    const admin = bearerFor("auth0|attribution-admin", ["access:admin"]);
    const graphql = `{ loo(id: "${id}") { id name notes } reportsForLoo(id: "${id}") { id contributor createdAt notes } }`;
    const responses = await Promise.all([
      callApi(`/api/loos/${id}`),
      callApi(`/api/loos?ids=${id}`),
      callApi(`/api/loos/${id}/reports?hydrate=true`),
      callApi(`/api/loos/${id}/reports?hydrate=true`, { headers: admin }),
      callApi(`/api/loos/geohash/${geohash?.slice(0, 6)}`),
      callApi(`/api/loos/proximity?lat=${LONDON.lat}&lng=${LONDON.lng}&radius=50`),
      callApi(`/api/loos/search?search=${encodeURIComponent(name)}`, { headers: admin }),
      callApi(`/api/graphql?query=${encodeURIComponent(graphql)}`),
    ]);

    const texts = [createdText];
    for (const response of responses) {
      expect(response.status).toBe(200);
      texts.push(await response.text());
    }
    // Sanity: each response is about this loo (history entries carry its
    // notes rather than its id).
    for (const text of texts.slice(1)) expect(text).toMatch(new RegExp(`${id}|Second`));
    for (const text of texts) {
      expect(text).not.toContain(sub);
      expect(text).not.toContain("updated_by_sub");
      expect(text).not.toContain("updatedBySub");
    }

    const exported = buildJson(
      (await new LooService(getPrismaClient()).getAllForExport())
        .filter((row) => row.id === id)
        .map(toExportToilet),
    );
    expect(exported).toContain(id);
    expect(exported).not.toContain(sub);
  });
});

/**
 * A signed-in user with no nickname or name is credited under their Auth0 sub
 * (extractContributor falls back to it). The sub is private: the toilet's
 * history shows admins a label in its place, as /admin/pending does.
 */
describe("history credited to an Auth0 sub", () => {
  it("shows admins a label, not the sub, in the API and on /admin/loos/:id", async () => {
    const { prisma, issueToken } = getTestContext();
    const service = new LooService(prisma);
    const hex = randomBytes(4).toString("hex");
    const unnamed = `auth0|unnamed-history-${hex}`;
    const named = `Named contributor ${hex}`;
    const id = randomBytes(12).toString("hex");

    await service.create(
      id,
      { name: `Unnamed history ${hex}`, location: { lat: 51.4, lng: -0.3 } },
      { contributor: unnamed, sub: unnamed },
    );
    cleanupManager.trackLoo(id);
    // A verify credits no one: its snapshot's latest contributor is still the
    // sub, recorded under the verifier's sub.
    const namedSub = `auth0|named-${hex}`;
    await service.verify(id, namedSub);
    await service.updateExisting(id, { notes: "Edited" }, { contributor: named, sub: namedSub });

    const api = await callApi(`/api/loos/${id}/reports?hydrate=true`, {
      headers: {
        Authorization: `Bearer ${issueToken({ permissions: ["access:admin"] })}`,
      },
    });
    expect(api.status).toBe(200);
    const text = await api.text();
    expect(text).not.toContain(unnamed);
    const { data } = JSON.parse(text) as { data: Array<{ contributor: string | null }> };
    expect(data.map((report) => report.contributor)).toEqual([
      UNNAMED_CONTRIBUTOR_LABEL,
      UNNAMED_CONTRIBUTOR_LABEL,
      named,
    ]);

    __adminRoleTestUtils.clearPermissionCache();
    const page = await callApi(`/admin/loos/${id}`, {
      headers: sessionHeaders({ sub: "auth0|test-admin", permissions: ["access:admin"] }),
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).not.toContain(unnamed);
    expect(html).toContain(UNNAMED_CONTRIBUTOR_LABEL);
    expect(html).toContain(named);
  });
});
