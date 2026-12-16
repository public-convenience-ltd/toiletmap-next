/**
 * GET /api/pending-changes/status: whether queued changes still wait (`waiting`) or were
 * approved (`accepted`), for the site to tell their sender. Every other id, a rejected change's
 * included, is left out, so the answer never says a change was rejected. The ids are the
 * credential: no sign-in, nothing else about a change, and never a cached answer.
 */
import { randomUUID } from "node:crypto";
import {
  type PendingChangeStatusResponse,
  PendingChangeStatusResponseSchema,
} from "@toiletmap/api-contract";
import { MAX_PENDING_STATUS_IDS } from "@toiletmap/api-contract/limits";
import { describe, expect, it } from "vitest";
import { EDGE_CACHE_HEADER } from "../../src/middleware/cache";
import { getPrismaClient } from "./setup";
import { useAuth0ManagementStub } from "./utils/auth0-management";
import { cleanupManager } from "./utils/cleanup";
import { createFixtureFactory } from "./utils/fixtures";
import type { QueuedBody } from "./utils/response-types";
import { adminSessionHeaders, bearer } from "./utils/session";
import { callApi, jsonRequest, readContract, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();

useAuth0ManagementStub();

/** An anonymous edit, queued: its 202's id, as the site keeps it. */
const queueEdit = async (looId: string, notes: string): Promise<string> => {
  const response = await callApi(`/api/loos/${looId}`, jsonRequest("PUT", { notes }));
  expect(response.status).toBe(202);
  const { id } = await readJson<QueuedBody>(response);
  cleanupManager.trackPendingChange(id);
  return id;
};

/** A moderator's decision, through the admin queue; returns where it redirected. */
const review = async (id: string, decision: "approve" | "reject") => {
  const response = await callApi(`/admin/pending/${id}/${decision}`, {
    method: "POST",
    headers: adminSessionHeaders(),
  });
  expect(response.status).toBe(302);
  return response.headers.get("location") ?? "";
};

const askStatus = (query: string) => callApi(`/api/pending-changes/status${query}`);

const statuses = async (ids: string[]): Promise<PendingChangeStatusResponse> => {
  const response = await askStatus(`?ids=${ids.join(",")}`);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get(EDGE_CACHE_HEADER)).toBeNull();
  return readContract(response, PendingChangeStatusResponseSchema);
};

const byId = (answer: PendingChangeStatusResponse) =>
  Object.fromEntries(answer.data.map(({ id, status }) => [id, status]));

describe("GET /api/pending-changes/status", () => {
  it("says waiting and accepted, and leaves out a rejected change and an unknown id alike", async () => {
    const loo = await fixtures.loos.create({ notes: "Before" });
    const waiting = await queueEdit(loo.id, "Waiting");
    const approved = await queueEdit(loo.id, "Approved");
    const rejected = await queueEdit(loo.id, "Rejected");
    const unknown = randomUUID();

    expect(await review(approved, "approve")).toContain("notice=approved");
    expect(await review(rejected, "reject")).toContain("notice=rejected");

    const answer = await statuses([waiting, approved, rejected, unknown]);
    expect(byId(answer)).toEqual({ [waiting]: "waiting", [approved]: "accepted" });
    // Only the id and its status: nothing about the toilet, the change or who sent it.
    for (const entry of answer.data) expect(Object.keys(entry).sort()).toEqual(["id", "status"]);

    // Asked about alone, a rejected change and an id that never existed get the same answer.
    expect(await statuses([rejected])).toEqual({ data: [] });
    expect(await statuses([unknown])).toEqual({ data: [] });
  });

  it("says accepted for a change approved with nothing to change", async () => {
    const loo = await fixtures.loos.create({ notes: "Before" });
    const id = await queueEdit(loo.id, "Same");
    // Someone else makes the same edit first, so approving it changes nothing.
    const direct = await callApi(
      `/api/loos/${loo.id}`,
      jsonRequest("PUT", { notes: "Same" }, bearer({ sub: "auth0|status-direct" })),
    );
    expect(direct.status).toBe(200);
    expect(await review(id, "approve")).toContain("notice=approved-noop");

    expect(byId(await statuses([id]))).toEqual({ [id]: "accepted" });
  });

  it("takes upper-case ids and repeats, and answers each id once", async () => {
    const loo = await fixtures.loos.create({ notes: "Before" });
    const id = await queueEdit(loo.id, "Waiting");
    expect(await statuses([id.toUpperCase(), id])).toEqual({
      data: [{ id, status: "waiting" }],
    });
  });

  it("is never a cached answer", async () => {
    const loo = await fixtures.loos.create({ notes: "Before" });
    const id = await queueEdit(loo.id, "Waiting");
    expect(byId(await statuses([id]))).toEqual({ [id]: "waiting" });
    await review(id, "approve");
    // The same URL straight after: a cached copy would still say waiting.
    expect(byId(await statuses([id]))).toEqual({ [id]: "accepted" });
  });

  it("refuses no ids, too many, a malformed id and other parameters", async () => {
    const tooMany = Array.from({ length: MAX_PENDING_STATUS_IDS + 1 }, () => randomUUID());
    const allowed = tooMany.slice(0, MAX_PENDING_STATUS_IDS);
    expect((await statuses(allowed)).data).toEqual([]);

    for (const query of [
      "",
      "?ids=",
      `?ids=${tooMany.join(",")}`,
      "?ids=not-a-uuid",
      `?ids=${randomUUID()},0123456789abcdef01234567`,
      `?ids=${randomUUID()}&ids=${randomUUID()}`,
      `?ids=${randomUUID()}&x=1`,
    ]) {
      const response = await askStatus(query);
      expect(response.status, query).toBe(400);
    }
  });

  it("needs no sign-in, and changes nothing", async () => {
    const loo = await fixtures.loos.create({ notes: "Before" });
    const id = await queueEdit(loo.id, "Waiting");
    // The row is still pending and unchanged after being asked about.
    const before = await getPrismaClient().pending_change.findUnique({ where: { id } });
    expect(byId(await statuses([id]))).toEqual({ [id]: "waiting" });
    const after = await getPrismaClient().pending_change.findUnique({ where: { id } });
    expect(after).toEqual(before);
  });
});
