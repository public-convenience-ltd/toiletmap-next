/**
 * A new-toilet save sent again (its answer was lost, or the reload after the insert failed, so
 * the form kept its draft) returns the toilet the first save added rather than adding it twice:
 * the same account, within REPEAT_CREATE_WINDOW_MINUTES, every field equal
 * (src/services/loo/writes.ts). The same for a create queued for moderation: the change already
 * queued by the same submitter is returned.
 *
 * Each test uses a fresh sub and a fresh place, because the audit history the check reads
 * outlives the test's cleanup.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { REPEAT_CREATE_WINDOW_MINUTES } from "../../src/services/loo/writes";
import { getPrismaClient } from "./setup";
import { cleanupManager } from "./utils/cleanup";
import { uniqueLocation } from "./utils/fixtures";
import type { LooResponse, QueuedBody } from "./utils/response-types";
import { bearer } from "./utils/session";
import { allowAnonymousContributions, callApi, jsonRequest, readJson } from "./utils/test-client";

// Written when changes from callers who are not signed in were queued: they still are where
// contributor access allows them. loos.contributor-access.spec.ts covers the default, account.
allowAnonymousContributions();

const freshSub = () => `auth0|repeat-create-${randomBytes(6).toString("hex")}`;

const newToilet = () => ({
  name: `Repeat ${randomBytes(3).toString("hex")}`,
  location: uniqueLocation(),
  accessible: true,
  babyChange: false,
  notes: "By the bandstand",
  openingTimes: [["09:00", "17:00"], [], [], [], [], [], []],
});

const create = async (body: unknown, headers: Record<string, string>) => {
  const response = await callApi("/api/loos", jsonRequest("POST", body, headers));
  expect(response.status).toBe(201);
  const loo = await readJson<LooResponse>(response);
  cleanupManager.trackLoo(loo.id);
  return loo;
};

const toiletsNamed = (name: string) => getPrismaClient().toilets.count({ where: { name } });

describe("POST /api/loos sent again by a signed-in account", () => {
  it("returns the toilet the first save added, and adds no second one", async () => {
    const headers = bearer({ sub: freshSub() });
    const body = newToilet();
    const first = await create(body, headers);
    const second = await create(body, headers);
    expect(second.id).toBe(first.id);
    expect(second).toEqual(first);
    expect(await toiletsNamed(body.name)).toBe(1);
  });

  it("adds one toilet when the same save arrives twice at once", async () => {
    const headers = bearer({ sub: freshSub() });
    const body = newToilet();
    const [first, second] = await Promise.all([create(body, headers), create(body, headers)]);
    expect(second.id).toBe(first.id);
    expect(await toiletsNamed(body.name)).toBe(1);
  });

  it.each([
    ["one field differs", { notes: "By the boating lake" }],
    ["a field set the first time is left out", { notes: undefined }],
    ["the place is a few metres away", "moved"],
  ] as const)("adds a second toilet at the same spot when %s", async (_label, change) => {
    const headers = bearer({ sub: freshSub() });
    const body = newToilet();
    const other =
      change === "moved"
        ? { ...body, location: { lat: body.location.lat + 0.00005, lng: body.location.lng } }
        : { ...body, ...change };
    const first = await create(body, headers);
    const second = await create(other, headers);
    expect(second.id).not.toBe(first.id);
    expect(await toiletsNamed(body.name)).toBe(2);
  });

  it("adds a second toilet when the first was added longer ago than the window", async () => {
    const headers = bearer({ sub: freshSub() });
    const body = newToilet();
    const first = await create(body, headers);
    // Age the first create's audit row past the window.
    await getPrismaClient().$executeRaw`
      UPDATE audit.record_version
      SET ts = ts - make_interval(mins => ${REPEAT_CREATE_WINDOW_MINUTES + 1}::int)
      WHERE op = 'INSERT' AND table_name = 'toilets' AND record ->> 'id' = ${first.id}
    `;
    const second = await create(body, headers);
    expect(second.id).not.toBe(first.id);
    expect(await toiletsNamed(body.name)).toBe(2);
  });

  it("adds a second toilet when another account sends the same save", async () => {
    const body = newToilet();
    const first = await create(body, bearer({ sub: freshSub() }));
    const second = await create(body, bearer({ sub: freshSub() }));
    expect(second.id).not.toBe(first.id);
    expect(await toiletsNamed(body.name)).toBe(2);
  });
});

describe("POST /api/loos queued for moderation, sent again", () => {
  const queue = async (body: unknown, ip: string) => {
    const response = await callApi(
      "/api/loos",
      jsonRequest("POST", body, { "CF-Connecting-IP": ip }),
    );
    expect(response.status).toBe(202);
    const queued = await readJson<QueuedBody>(response);
    cleanupManager.trackPendingChange(queued.id);
    return queued;
  };

  const pendingCreatesNamed = (name: string) =>
    getPrismaClient().pending_change.count({
      where: { type: "create", payload: { path: ["name"], equals: name } },
    });

  const freshIp = () => `198.51.100.${Math.floor(Math.random() * 250) + 1}`;

  it("returns the change already queued by the same submitter", async () => {
    const body = newToilet();
    const ip = freshIp();
    const first = await queue(body, ip);
    const second = await queue(body, ip);
    expect(second.id).toBe(first.id);
    expect(await pendingCreatesNamed(body.name)).toBe(1);
  });

  it("queues a second change for a different body or another submitter", async () => {
    const body = newToilet();
    const ip = freshIp();
    await queue(body, ip);
    await queue({ ...body, notes: "By the boating lake" }, ip);
    await queue(body, ip === "203.0.113.7" ? "203.0.113.8" : "203.0.113.7");
    expect(await pendingCreatesNamed(body.name)).toBe(3);
  });
});
