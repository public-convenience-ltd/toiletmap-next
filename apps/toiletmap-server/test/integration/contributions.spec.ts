/**
 * GET /api/contributions: the signed-in caller's own contributions (ContributionsService), for
 * the site's private page. Only the token's own account; every kind of change on the map as
 * one kind; a queued change waits, then shows on the map once approved (attributed to its
 * submitter); a rejected one is in neither list and no count, and nothing says it existed.
 */
import { randomBytes } from "node:crypto";
import { type ContributionsResponse, ContributionsResponseSchema } from "@toiletmap/api-contract";
import { describe, expect, it } from "vitest";
import { EDGE_CACHE_HEADER } from "../../src/middleware/cache";
import { useAuth0ManagementStub } from "./utils/auth0-management";
import { cleanupManager } from "./utils/cleanup";
import { createFixtureFactory } from "./utils/fixtures";
import { settingsWithWriteMode } from "./utils/kv-fake";
import type { QueuedBody, SavedLooBody } from "./utils/response-types";
import { adminSessionHeaders, bearer } from "./utils/session";
import { callApi, jsonRequest, readContract, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();

useAuth0ManagementStub();

type Headers = Record<string, string>;

/** A distinctive account per test, so no other test's writes are counted. */
const newAccount = () => bearer({ sub: `auth0|contributions-${randomBytes(6).toString("hex")}` });

const LONDON = { lat: 51.5072, lng: -0.1276 };

/** Every write is queued for a non-admin, as in the kill switch's queue mode. */
const queueMode = () => ({ env: { SETTINGS: settingsWithWriteMode("queue") } });

const contributions = async (headers: Headers, query = ""): Promise<ContributionsResponse> => {
  const response = await callApi(`/api/contributions${query}`, { headers });
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get(EDGE_CACHE_HEADER)).toBeNull();
  return readContract(response, ContributionsResponseSchema);
};

const write = async (
  path: string,
  method: "POST" | "PUT",
  body: object,
  headers: Headers,
  options?: ReturnType<typeof queueMode>,
) => callApi(path, jsonRequest(method, body, headers), options);

const queue = async (path: string, method: "POST" | "PUT", body: object, headers: Headers) => {
  const response = await write(path, method, body, headers, queueMode());
  expect(response.status).toBe(202);
  const { id } = await readJson<QueuedBody>(response);
  cleanupManager.trackPendingChange(id);
  return id;
};

const review = async (pendingId: string, decision: "approve" | "reject") => {
  const response = await callApi(`/admin/pending/${pendingId}/${decision}`, {
    method: "POST",
    headers: adminSessionHeaders(),
  });
  expect(response.headers.get("location")).toBe(
    `/admin/pending?notice=${decision === "approve" ? "approved" : "rejected"}`,
  );
};

const NOTHING = { added: 0, edited: 0, removed: 0, restored: 0, confirmed: 0 };

describe("GET /api/contributions", () => {
  it("is 401 without a token, in the shape of the API's other 401s", async () => {
    const response = await callApi("/api/contributions");
    expect(response.status).toBe(401);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await readJson(response)).toEqual({ message: "Unauthorized" });

    const badToken = await callApi("/api/contributions", {
      headers: { Authorization: "Bearer not-a-token" },
    });
    expect(badToken.status).toBe(401);
  });

  it("takes no parameter that could name an account", async () => {
    for (const query of ["?sub=auth0|someone", "?before=abc", "?before=0", "?limit=51"]) {
      const response = await callApi(`/api/contributions${query}`, { headers: newAccount() });
      expect(response.status, query).toBe(400);
    }
  });

  it("lists an account's own additions, edits, removals, restores and confirmations, each as one kind", async () => {
    const me = newAccount();
    const someoneElse = newAccount();

    const created = await write("/api/loos", "POST", { name: "Mine", location: LONDON }, me);
    expect(created.status).toBe(201);
    const { id } = await readJson<SavedLooBody>(created);
    cleanupManager.trackLoo(id);

    const theirs = await fixtures.loos.create({ name: "Theirs" });
    expect((await write(`/api/loos/${theirs.id}`, "PUT", { notes: "Edited" }, me)).status).toBe(
      200,
    );
    expect(
      (await write(`/api/loos/${theirs.id}/report`, "POST", { reason: "not_public" }, me)).status,
    ).toBe(200);
    expect((await write(`/api/loos/${theirs.id}/restore`, "POST", {}, me)).status).toBe(200);
    expect(
      (await callApi(`/api/loos/${theirs.id}/verify`, { method: "POST", headers: me })).status,
    ).toBe(200);

    // Another account's changes to the same toilets are not this account's.
    expect((await write(`/api/loos/${id}`, "PUT", { notes: "Not mine" }, someoneElse)).status).toBe(
      200,
    );
    expect(
      (await callApi(`/api/loos/${theirs.id}/verify`, { method: "POST", headers: someoneElse }))
        .status,
    ).toBe(200);

    const mine = await contributions(me);
    expect(mine.summary).toEqual({ added: 1, edited: 1, removed: 1, restored: 1, confirmed: 1 });
    expect(mine.awaiting).toEqual([]);
    expect(mine.nextBefore).toBeNull();
    expect(mine.changes.map(({ looId, name, kind }) => ({ looId, name, kind }))).toEqual([
      { looId: theirs.id, name: "Theirs", kind: "confirmed" },
      { looId: theirs.id, name: "Theirs", kind: "restored" },
      { looId: theirs.id, name: "Theirs", kind: "removed" },
      { looId: theirs.id, name: "Theirs", kind: "edited" },
      { looId: id, name: "Mine", kind: "added" },
    ]);
    const times = mine.changes.map((change) => Date.parse(change.at));
    expect(times).toEqual([...times].sort((a, b) => b - a));

    const theirsList = await contributions(someoneElse);
    expect(theirsList.summary).toEqual({ ...NOTHING, edited: 1, confirmed: 1 });
    expect(theirsList.changes.map(({ looId, kind }) => ({ looId, kind }))).toEqual([
      { looId: theirs.id, kind: "confirmed" },
      { looId: id, kind: "edited" },
    ]);

    // Nothing about anyone: no account, contributor or moderator.
    expect(JSON.stringify(mine)).not.toMatch(/auth0\||contributor|reviewed/i);
  });

  it("lists a queued change while it waits, and on the map once approved, as the submitter's", async () => {
    const me = newAccount();
    const loo = await fixtures.loos.create({ name: "Station", notes: "Before" });

    const editId = await queue(`/api/loos/${loo.id}`, "PUT", { notes: "After", men: true }, me);
    const createId = await queue("/api/loos", "POST", { name: "New one", location: LONDON }, me);
    const reportId = await queue(
      `/api/loos/${loo.id}/report`,
      "POST",
      { reason: "not_public" },
      me,
    );

    const waiting = await contributions(me);
    expect(waiting.summary).toEqual(NOTHING);
    expect(waiting.changes).toEqual([]);
    expect(
      waiting.awaiting.map(({ submittedAt: _, fields, ...change }) => ({
        ...change,
        fields: [...fields].sort(),
      })),
    ).toEqual([
      { id: editId, type: "update", looId: loo.id, name: "Station", fields: ["men", "notes"] },
      { id: createId, type: "create", looId: null, name: "New one", fields: ["location", "name"] },
      { id: reportId, type: "remove", looId: loo.id, name: "Station", fields: [] },
    ]);
    // No payload values.
    expect(JSON.stringify(waiting)).not.toContain("After");

    await review(editId, "approve");
    await review(createId, "approve");

    const approved = await contributions(me);
    expect(approved.awaiting.map((change) => change.id)).toEqual([reportId]);
    expect(approved.summary).toEqual({ ...NOTHING, added: 1, edited: 1 });
    const [added, edited] = approved.changes;
    expect(edited).toMatchObject({ looId: loo.id, name: "Station", kind: "edited" });
    expect(added).toMatchObject({ name: "New one", kind: "added" });
    if (added) cleanupManager.trackLoo(added.looId);
  });

  it("drops a rejected change silently: in neither list, no count, nothing that says so", async () => {
    const me = newAccount();
    const loo = await fixtures.loos.create({ name: "Kiosk" });
    const removed = await fixtures.loos.create({ name: "Closed", active: false });
    // Something on the map already, so the answer is not empty either way.
    expect(
      (await callApi(`/api/loos/${loo.id}/verify`, { method: "POST", headers: me })).status,
    ).toBe(200);
    const before = await contributions(me);

    const editId = await queue(`/api/loos/${loo.id}`, "PUT", { notes: "Rejected" }, me);
    const createId = await queue("/api/loos", "POST", { name: "Never", location: LONDON }, me);
    const restoreId = await queue(`/api/loos/${removed.id}/restore`, "POST", {}, me);
    expect((await contributions(me)).awaiting).toHaveLength(3);

    for (const id of [editId, createId, restoreId]) await review(id, "reject");

    const after = await contributions(me);
    expect(after).toEqual(before);
    expect(JSON.stringify(after)).not.toMatch(/reject|declin|refus|status/i);
  });

  it("pages its changes newest first with a keyset cursor", async () => {
    const me = newAccount();
    const loo = await fixtures.loos.create();
    for (let i = 0; i < 5; i++) {
      expect((await write(`/api/loos/${loo.id}`, "PUT", { notes: `Edit ${i}` }, me)).status).toBe(
        200,
      );
    }

    const all = await contributions(me);
    expect(all.changes).toHaveLength(5);
    expect(all.nextBefore).toBeNull();

    const seen: string[] = [];
    let query = "?limit=2";
    const pages: number[] = [];
    for (;;) {
      const page = await contributions(me, query);
      pages.push(page.changes.length);
      seen.push(...page.changes.map((change) => change.at));
      // The summary and the waiting list are whole on every page.
      expect(page.summary).toEqual(all.summary);
      if (!page.nextBefore) break;
      query = `?limit=2&before=${page.nextBefore}`;
    }
    expect(pages).toEqual([2, 2, 1]);
    expect(seen).toEqual(all.changes.map((change) => change.at));
  });

  it("reads a cursor naming another account's change as an unknown one", async () => {
    const me = newAccount();
    const someoneElse = newAccount();
    const loo = await fixtures.loos.create();
    expect((await write(`/api/loos/${loo.id}`, "PUT", { notes: "Mine" }, me)).status).toBe(200);
    // Theirs come after mine, so a cursor placed at theirs would reach back to mine.
    for (let i = 0; i < 2; i++) {
      expect(
        (await write(`/api/loos/${loo.id}`, "PUT", { notes: `Theirs ${i}` }, someoneElse)).status,
      ).toBe(200);
    }
    const theirId = (await contributions(someoneElse, "?limit=1")).nextBefore;
    expect(theirId).not.toBeNull();

    const unknown = await contributions(me, "?before=999999999999999999");
    expect(unknown.changes).toEqual([]);
    expect(unknown.nextBefore).toBeNull();
    expect(await contributions(me, `?before=${theirId}`)).toEqual(unknown);
  });

  it("never lists another account's waiting changes", async () => {
    const me = newAccount();
    const someoneElse = newAccount();
    const loo = await fixtures.loos.create({ name: "Station" });

    const mineId = await queue(`/api/loos/${loo.id}`, "PUT", { notes: "Mine" }, me);
    const theirEditId = await queue(`/api/loos/${loo.id}`, "PUT", { notes: "Theirs" }, someoneElse);
    const theirCreateId = await queue(
      "/api/loos",
      "POST",
      { name: "Theirs", location: LONDON },
      someoneElse,
    );

    expect((await contributions(me)).awaiting.map((change) => change.id)).toEqual([mineId]);
    expect((await contributions(someoneElse)).awaiting.map((change) => change.id).sort()).toEqual(
      [theirEditId, theirCreateId].sort(),
    );
  });

  it("never gives one caller another's answer", async () => {
    // The same URL, one caller after the other: an edge or shared cache would replay the first.
    const first = newAccount();
    const second = newAccount();
    const loo = await fixtures.loos.create();
    expect(
      (await callApi(`/api/loos/${loo.id}/verify`, { method: "POST", headers: first })).status,
    ).toBe(200);

    expect((await contributions(first)).summary).toEqual({ ...NOTHING, confirmed: 1 });
    expect((await contributions(second)).summary).toEqual(NOTHING);
    expect((await callApi("/api/contributions")).status).toBe(401);
    expect((await contributions(first)).summary).toEqual({ ...NOTHING, confirmed: 1 });
  });
});
