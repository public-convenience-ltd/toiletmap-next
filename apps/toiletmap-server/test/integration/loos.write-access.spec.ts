/**
 * GET /api/loos/write-access: whether the caller's loo writes would go live straight away
 * (writeAccess in src/services/loo-write/write-pipeline.ts). The site asks it before showing
 * a form, so its answer must be what a write by the same caller then gets, and it is per
 * caller, so no cache may keep it. A caller who is not signed in is refused
 * (`sign_in_required`) unless contributor access allows anonymous changes.
 */
import { WriteAccessResponseSchema } from "@toiletmap/api-contract";
import { beforeEach, describe, expect, it } from "vitest";
import { EDGE_CACHE_HEADER } from "../../src/middleware/cache";
import { __contributorAccessTestUtils } from "../../src/services/contributor-access";
import { __writeModeTestUtils } from "../../src/services/write-mode";
import type { Env } from "../../src/types";
import { BLOCKED_SUB, LOOKUP_FAILS_SUB, useAuth0ManagementStub } from "./utils/auth0-management";
import { cleanupManager } from "./utils/cleanup";
import { createFixtureFactory } from "./utils/fixtures";
import { settingsAllowingAnonymous, settingsWithWriteMode } from "./utils/kv-fake";
import type { QueuedBody } from "./utils/response-types";
import { bearer } from "./utils/session";
import { callApi, jsonRequest, readContract, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();

useAuth0ManagementStub();

beforeEach(() => {
  __writeModeTestUtils.reset();
  __contributorAccessTestUtils.reset();
});

type Headers = Record<string, string>;

const anonymous = (): Headers => ({});
const contributor = () => bearer({ sub: "auth0|write-access-contributor" });
const admin = () => bearer({ sub: "auth0|write-access-admin", permissions: ["access:admin"] });
const blocked = () => bearer({ sub: BLOCKED_SUB });
const unconfirmed = () => bearer({ sub: LOOKUP_FAILS_SUB });

const LONDON = { lat: 51.5072, lng: -0.1276 };

const withMode = (mode: string, contributorAccess?: string): Partial<Env> => ({
  SETTINGS: settingsWithWriteMode(mode, contributorAccess),
});
const anonymousAllowed = (): Partial<Env> => ({ SETTINGS: settingsAllowingAnonymous() });

const SIGN_IN_REQUIRED = { direct: false, reason: "sign_in_required", largeMovesDirect: false };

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
    ["anonymous", anonymous, undefined, SIGN_IN_REQUIRED],
    ["anonymous, account", anonymous, withMode("open", "account"), SIGN_IN_REQUIRED],
    [
      "anonymous, anonymous allowed",
      anonymous,
      anonymousAllowed(),
      { direct: false, largeMovesDirect: false },
    ],
    ["signed in", contributor, undefined, { direct: true, largeMovesDirect: false }],
    [
      "signed in, anonymous allowed",
      contributor,
      anonymousAllowed(),
      { direct: true, largeMovesDirect: false },
    ],
    ["blocked in Auth0", blocked, undefined, { direct: false, largeMovesDirect: false }],
    ["block status unknown", unconfirmed, undefined, { direct: false, largeMovesDirect: false }],
    ["an admin", admin, undefined, { direct: true, largeMovesDirect: true }],
    [
      "signed in, queue mode",
      contributor,
      withMode("queue"),
      { direct: false, reason: "queue_mode", largeMovesDirect: false },
    ],
    ["an admin, queue mode", admin, withMode("queue"), { direct: true, largeMovesDirect: true }],
    ["anonymous, queue mode", anonymous, withMode("queue"), SIGN_IN_REQUIRED],
    [
      "anonymous, queue mode, anonymous allowed",
      anonymous,
      withMode("queue", "anonymous"),
      { direct: false, reason: "queue_mode", largeMovesDirect: false },
    ],
    [
      "anonymous, read-only",
      anonymous,
      withMode("read-only"),
      { direct: false, reason: "read_only", largeMovesDirect: false },
    ],
    [
      "signed in, read-only",
      contributor,
      withMode("read-only"),
      { direct: false, reason: "read_only", largeMovesDirect: false },
    ],
    [
      "an admin, read-only",
      admin,
      withMode("read-only"),
      { direct: false, reason: "read_only", largeMovesDirect: false },
    ],
  ] as const)(
    "%s: %j, which a write by the same caller then gets",
    async (_caller, headers, env, expected) => {
      await expectAnswer(await askWriteAccess(headers(), env), expected);

      // The same caller edits a toilet: applied when the answer said direct, queued (with the
      // same reason) when it did not, refused while paused or until they sign in.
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
      } else if ("reason" in expected && expected.reason === "sign_in_required") {
        expect(write.status).toBe(401);
        expect(await readJson<{ error: string }>(write)).toMatchObject({
          error: "sign_in_required",
        });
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
    await expectAnswer(await askWriteAccess(admin()), { direct: true, largeMovesDirect: true });
    await expectAnswer(await askWriteAccess(anonymous()), SIGN_IN_REQUIRED);
    await expectAnswer(await askWriteAccess(contributor()), {
      direct: true,
      largeMovesDirect: false,
    });
    await expectAnswer(await askWriteAccess(blocked()), { direct: false, largeMovesDirect: false });
  });

  it.each([
    ["an admin", admin, undefined],
    ["signed in", contributor, undefined],
    ["an admin, queue mode", admin, withMode("queue")],
    ["signed in, queue mode", contributor, withMode("queue")],
  ] as const)(
    "%s: largeMovesDirect is whether a move of more than 50 m is then applied",
    async (_caller, headers, env) => {
      const response = await askWriteAccess(headers(), env);
      const { largeMovesDirect } = await readContract(response, WriteAccessResponseSchema);

      // MAX_DIRECT_MOVE_METRES is 50: 100 m north is well past it.
      const loo = await fixtures.loos.create({ location: LONDON });
      const write = await callApi(
        `/api/loos/${loo.id}`,
        jsonRequest(
          "PUT",
          { location: { lat: LONDON.lat + 100 / 111_320, lng: LONDON.lng } },
          headers(),
        ),
        { env },
      );
      expect(write.status).toBe(largeMovesDirect ? 200 : 202);
      if (write.status === 202)
        cleanupManager.trackPendingChange((await readJson<QueuedBody>(write)).id);
    },
  );

  it("is not taken for a loo id, and refuses query parameters", async () => {
    const response = await callApi("/api/loos/write-access?x=1");
    expect(response.status).toBe(400);
    expect(await readJson<{ message: string }>(response)).toMatchObject({
      message: "Invalid write-access query",
    });
  });
});
