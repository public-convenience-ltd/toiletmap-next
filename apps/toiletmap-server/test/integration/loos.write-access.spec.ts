/**
 * GET /api/loos/write-access: whether the caller's loo writes would go live straight away
 * (writeAccess in src/services/loo-write/write-pipeline.ts). The site asks it before showing
 * a form, so its answer must be what a write by the same caller then gets, and it is per
 * caller, so no cache may keep it.
 */
import { WriteAccessResponseSchema } from "@toiletmap/api-contract";
import { beforeEach, describe, expect, it } from "vitest";
import { EDGE_CACHE_HEADER } from "../../src/middleware/cache";
import { __writeModeTestUtils } from "../../src/services/write-mode";
import type { Env } from "../../src/types";
import { BLOCKED_SUB, LOOKUP_FAILS_SUB, useAuth0ManagementStub } from "./utils/auth0-management";
import { cleanupManager } from "./utils/cleanup";
import { createFixtureFactory } from "./utils/fixtures";
import { settingsWithWriteMode } from "./utils/kv-fake";
import type { QueuedBody } from "./utils/response-types";
import { bearer } from "./utils/session";
import { callApi, jsonRequest, readContract, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();

useAuth0ManagementStub();

beforeEach(() => {
  __writeModeTestUtils.reset();
});

type Headers = Record<string, string>;

const anonymous = (): Headers => ({});
const contributor = () => bearer({ sub: "auth0|write-access-contributor" });
const admin = () => bearer({ sub: "auth0|write-access-admin", permissions: ["access:admin"] });
const blocked = () => bearer({ sub: BLOCKED_SUB });
const unconfirmed = () => bearer({ sub: LOOKUP_FAILS_SUB });

const withMode = (mode: string): Partial<Env> => ({ SETTINGS: settingsWithWriteMode(mode) });

const askWriteAccess = (headers: Headers, env?: Partial<Env>) =>
  callApi("/api/loos/write-access", { headers }, { env });

const expectAnswer = async (response: Response, expected: object) => {
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(response.headers.get(EDGE_CACHE_HEADER)).toBeNull();
  expect(await readContract(response, WriteAccessResponseSchema)).toEqual(expected);
};

describe("GET /api/loos/write-access", () => {
  it.each([
    ["anonymous", anonymous, undefined, { direct: false }],
    ["signed in", contributor, undefined, { direct: true }],
    ["blocked in Auth0", blocked, undefined, { direct: false }],
    ["block status unknown", unconfirmed, undefined, { direct: false }],
    ["an admin", admin, undefined, { direct: true }],
    [
      "signed in, queue mode",
      contributor,
      withMode("queue"),
      {
        direct: false,
        reason: "queue_mode",
      },
    ],
    ["an admin, queue mode", admin, withMode("queue"), { direct: true }],
    [
      "anonymous, queue mode",
      anonymous,
      withMode("queue"),
      {
        direct: false,
        reason: "queue_mode",
      },
    ],
    [
      "signed in, read-only",
      contributor,
      withMode("read-only"),
      {
        direct: false,
        reason: "read_only",
      },
    ],
    ["an admin, read-only", admin, withMode("read-only"), { direct: false, reason: "read_only" }],
  ] as const)(
    "%s: %j, which a write by the same caller then gets",
    async (_caller, headers, env, expected) => {
      await expectAnswer(await askWriteAccess(headers(), env), expected);

      // The same caller edits a toilet: applied when the answer said direct, queued (with the
      // same reason) when it did not, refused while paused.
      const loo = await fixtures.loos.create({ notes: "Before" });
      const write = await callApi(
        `/api/loos/${loo.id}`,
        jsonRequest("PUT", { notes: "After" }, headers()),
        { env },
      );
      if (expected.direct) {
        expect(write.status).toBe(200);
      } else if ("reason" in expected && expected.reason === "read_only") {
        expect(write.status).toBe(503);
      } else {
        expect(write.status).toBe(202);
        const body = await readJson<QueuedBody>(write);
        cleanupManager.trackPendingChange(body.id);
        expect(body.reason).toBe("reason" in expected ? expected.reason : undefined);
      }
    },
  );

  it("never gives one caller another's answer", async () => {
    // The same URL, one caller after the other: an edge or shared cache would replay the first.
    await expectAnswer(await askWriteAccess(admin()), { direct: true });
    await expectAnswer(await askWriteAccess(anonymous()), { direct: false });
    await expectAnswer(await askWriteAccess(contributor()), { direct: true });
    await expectAnswer(await askWriteAccess(blocked()), { direct: false });
  });

  it("is not taken for a loo id, and refuses query parameters", async () => {
    const response = await callApi("/api/loos/write-access?x=1");
    expect(response.status).toBe(400);
    expect(await readJson<{ message: string }>(response)).toMatchObject({
      message: "Invalid write-access query",
    });
  });
});
