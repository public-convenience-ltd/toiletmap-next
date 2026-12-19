/**
 * Contributing needs an account (src/services/contributor-access.ts): an add, edit, report or
 * restore from a caller who is not signed in is refused with 401 `sign_in_required` before its
 * body is read, whatever the SETTINGS KV namespace holds. Nothing is queued, the queued-write
 * limit is not spent and no moderation alert is sent. Verify stays open to everyone.
 * Read-only still answers first. Changes queued earlier without an account stay reviewable.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __moderationAlertTestUtils } from "../../src/services/moderation-alert";
import { __writeModeTestUtils } from "../../src/services/write-mode";
import type { Env } from "../../src/types";
import { createCapturingExecutionContext } from "../helpers/worker";
import { getPrismaClient, getTestContext } from "./setup";
import { BLOCKED_SUB, LOOKUP_FAILS_SUB, useAuth0ManagementStub } from "./utils/auth0-management";
import { cleanupManager } from "./utils/cleanup";
import { createFixtureFactory, uniqueLocation } from "./utils/fixtures";
import { FakeKvNamespace, settingsWithWriteMode } from "./utils/kv-fake";
import type { QueuedBody } from "./utils/response-types";
import { adminSessionHeaders, bearer, sessionHeaders, TEST_ORIGIN } from "./utils/session";
import { callApi, jsonRequest, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();

useAuth0ManagementStub();

beforeEach(() => {
  __writeModeTestUtils.reset();
  __moderationAlertTestUtils.reset();
});
afterEach(() => vi.restoreAllMocks());

type Headers = Record<string, string>;

const WEBHOOK = "https://hooks.slack.test/services/T000/B000/contributor-access";

/** One change's card in the queue's HTML (its meta line names the sender). */
const cardFor = (html: string, changeId: string): string => {
  const card = new RegExp(
    `<li class="admin-card" id="change-${changeId}">[\\s\\S]*?</li>(?=<li class="admin-card"|</ol>)`,
  ).exec(html)?.[0];
  if (!card) throw new Error(`No card rendered for change ${changeId}`);
  return card;
};

/** A limiter that counts its calls: a refused write must never spend the queued-write limit. */
const countingLimiter = () => {
  const limit = vi.fn(async (_options: { key: string }) => ({ success: true }));
  return { limit, binding: { limit } as Env["RATE_LIMIT_ANON_WRITE"] };
};

/** Each add, edit, report and restore, against a fresh loo. */
const contributions = [
  {
    name: "POST /api/loos",
    send: (headers: Headers, env: Partial<Env>, ctx?: ExecutionContext) =>
      callApi(
        "/api/loos",
        jsonRequest(
          "POST",
          { name: `Contributor ${randomBytes(4).toString("hex")}`, location: uniqueLocation() },
          headers,
        ),
        { env, ctx },
      ),
  },
  {
    name: "PUT /api/loos/:id",
    send: async (headers: Headers, env: Partial<Env>, ctx?: ExecutionContext) => {
      const loo = await fixtures.loos.create({ notes: "Before" });
      return callApi(`/api/loos/${loo.id}`, jsonRequest("PUT", { notes: "After" }, headers), {
        env,
        ctx,
      });
    },
  },
  {
    name: "POST /api/loos/:id/report",
    send: async (headers: Headers, env: Partial<Env>, ctx?: ExecutionContext) => {
      const loo = await fixtures.loos.create();
      return callApi(
        `/api/loos/${loo.id}/report`,
        jsonRequest("POST", { reason: "not_public" }, headers),
        { env, ctx },
      );
    },
  },
  {
    name: "POST /api/loos/:id/restore",
    send: async (headers: Headers, env: Partial<Env>, ctx?: ExecutionContext) => {
      const loo = await fixtures.loos.create({ active: false, removalReason: "Closed" });
      return callApi(`/api/loos/${loo.id}/restore`, jsonRequest("POST", {}, headers), {
        env,
        ctx,
      });
    },
  },
] as const;

const pendingCount = () => getPrismaClient().pending_change.count();

const expectRefused = async (response: Response, error = "sign_in_required") => {
  expect(response.status).toBe(401);
  const body = await readJson<{ error: string; message: string }>(response);
  expect(body.error).toBe(error);
  expect(body.message).toMatch(/sign/i);
};

/**
 * What SETTINGS may hold. No key there lets anyone contribute without an account: a
 * `contributor_access` value left in KV from before (an older setting) has no effect.
 */
const settingsStates: [string, () => Partial<Env>][] = [
  ["no SETTINGS binding", () => ({ SETTINGS: undefined })],
  ["an empty SETTINGS", () => ({ SETTINGS: new FakeKvNamespace().asBinding() })],
  [
    "a stray contributor_access=anonymous",
    () => ({ SETTINGS: new FakeKvNamespace({ contributor_access: "anonymous" }).asBinding() }),
  ],
  [
    "a KV read that fails",
    () => {
      const kv = new FakeKvNamespace({ contributor_access: "anonymous" });
      kv.failWith = new Error("KV unavailable");
      return { SETTINGS: kv.asBinding() };
    },
  ],
];

describe("contributing needs an account", () => {
  describe.each(settingsStates)("with %s", (_label, settings) => {
    it.each(contributions)(
      "$name from a caller who is not signed in is refused, and nothing is queued",
      async ({ send }) => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const before = await pendingCount();
        const response = await send({}, settings());
        await expectRefused(response);
        expect(await pendingCount()).toBe(before);
      },
    );
  });

  it.each(contributions)(
    "$name: refuses before the limiters, the alerts or the body",
    async ({ name, send }) => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const queued = countingLimiter();
      const signedIn = countingLimiter();
      const { ctx, settle } = createCapturingExecutionContext();
      const before = await pendingCount();

      const response = await send(
        {},
        {
          RATE_LIMIT_ANON_WRITE: queued.binding,
          RATE_LIMIT_WRITE: signedIn.binding,
          MODERATION_SLACK_WEBHOOK: WEBHOOK,
        },
        ctx,
      );
      await expectRefused(response);
      await settle();

      expect(queued.limit, name).not.toHaveBeenCalled();
      expect(signedIn.limit, name).not.toHaveBeenCalled();
      expect(fetchSpy.mock.calls.map(([input]) => String(input))).not.toContain(WEBHOOK);
      expect(await pendingCount()).toBe(before);
    },
  );

  it("refuses a body that would be invalid or too large with the same 401", async () => {
    const loo = await fixtures.loos.create();
    for (const [path, init] of [
      ["/api/loos", jsonRequest("POST", { openingTimes: [["invalid"]] })],
      ["/api/loos", { method: "POST", headers: { "content-type": "text/plain" }, body: "x" }],
      [`/api/loos/${loo.id}`, jsonRequest("PUT", { notes: "x".repeat(70 * 1024) })],
      [`/api/loos/${loo.id}/report`, { method: "POST", headers: {}, body: "{not json" }],
    ] as const) {
      await expectRefused(await callApi(path, init));
    }
  });

  it("refuses an id that is not a loo id with the same 401, before it is validated", async () => {
    await expectRefused(await callApi("/api/loos/not-a-loo", jsonRequest("PUT", { notes: "x" })));
  });

  it("still lets a caller who is not signed in verify, under the queued-write limit", async () => {
    const loo = await fixtures.loos.create();
    const queued = countingLimiter();
    const response = await callApi(
      `/api/loos/${loo.id}/verify`,
      { method: "POST" },
      {
        env: { RATE_LIMIT_ANON_WRITE: queued.binding },
      },
    );
    expect(response.status).toBe(200);
    expect(await readJson<{ verifiedAt: string }>(response)).toHaveProperty("verifiedAt");
    expect(queued.limit).toHaveBeenCalledTimes(1);
  });

  it("answers read-only first, before asking for an account", async () => {
    for (const { send } of contributions) {
      const response = await send({}, { SETTINGS: settingsWithWriteMode("read-only") });
      expect(response.status).toBe(503);
      expect(await readJson<{ error: string }>(response)).toMatchObject({ error: "read_only" });
    }
  });

  it("refuses a caller who is not signed in in queue mode, and still queues a signed-in one", async () => {
    const env = { SETTINGS: settingsWithWriteMode("queue") };
    for (const { send } of contributions) {
      await expectRefused(await send({}, env));
      const queued = await send(bearer({ sub: "auth0|contributor-access-queue" }), env);
      expect(queued.status).toBe(202);
      const body = await readJson<QueuedBody>(queued);
      cleanupManager.trackPendingChange(body.id);
      expect(body.reason).toBe("queue_mode");
    }
  });

  describe("signed-in callers are treated as before", () => {
    const m2m = { sub: "contributor-access-m2m@clients", gty: "client-credentials" };
    it.each([
      ["signed in", () => bearer({ sub: "auth0|contributor-access-user" }), "direct"],
      [
        "an admin",
        () => bearer({ sub: "auth0|ca-admin", permissions: ["access:admin"] }),
        "direct",
      ],
      ["blocked in Auth0", () => bearer({ sub: BLOCKED_SUB }), "queued"],
      ["block status unknown", () => bearer({ sub: LOOKUP_FAILS_SUB }), "queued"],
      ["machine-to-machine", () => bearer(m2m), "queued"],
      [
        "machine-to-machine with access:admin",
        () => bearer({ ...m2m, permissions: ["access:admin"] }),
        "direct",
      ],
      [
        "a cookie session",
        () => sessionHeaders({ sub: "auth0|contributor-access-session" }),
        "direct",
      ],
    ] as const)("%s: %s", async (_caller, headers, outcome) => {
      for (const { name, send } of contributions) {
        const response = await send(headers(), {});
        if (outcome === "direct") {
          expect(response.status, name).toBeOneOf([200, 201]);
        } else {
          expect(response.status, name).toBe(202);
          cleanupManager.trackPendingChange((await readJson<QueuedBody>(response)).id);
        }
      }
    });

    it("still answers a bearer token that fails to verify with a plain 401", async () => {
      // For another API: it fails to verify here, as an expired one does.
      const token = getTestContext().issueToken({ aud: "https://another-api.example" });
      for (const { name, send } of contributions) {
        const response = await send({ Authorization: `Bearer ${token}` }, {});
        expect(response.status, name).toBe(401);
        expect(await readJson<{ error?: string }>(response), name).not.toHaveProperty("error");
      }
    });
  });

  it("says a cookie session whose access token no longer verifies has expired", async () => {
    const stale = getTestContext().issueToken({
      sub: "auth0|ended-session",
      aud: "https://another-api.example",
    });
    for (const { name, send } of contributions) {
      const response = await send({ Cookie: `access_token=${stale}`, Origin: TEST_ORIGIN }, {});
      await expectRefused(response, "session_expired");
      expect(response.headers.get("set-cookie") ?? "", name).toContain("access_token=;");
    }
  });

  it("a stray contributor_access=anonymous changes nothing else either", async () => {
    const env = {
      SETTINGS: new FakeKvNamespace({ contributor_access: "anonymous" }).asBinding(),
    };
    const access = await callApi("/api/loos/write-access", {}, { env });
    expect(await readJson(access)).toEqual({
      direct: false,
      reason: "sign_in_required",
      largeMovesDirect: false,
    });
    const loo = await fixtures.loos.create();
    expect((await callApi(`/api/loos/${loo.id}/verify`, { method: "POST" }, { env })).status).toBe(
      200,
    );
  });

  it("keeps changes queued earlier from callers who were not signed in reviewable and approvable", async () => {
    const loo = await fixtures.loos.create({ notes: "Before" });
    // Queued before an account was needed: no submitter, only an IP.
    const { id } = await fixtures.pendingChanges.create({
      type: "update",
      loo_id: loo.id,
      payload: { notes: "Suggested before accounts were required" },
      ip: "198.51.100.77",
    });
    // A signed-in sender's change on another toilet, whose card must not carry the label.
    const other = await fixtures.loos.create({ notes: "Before" });
    const signedIn = await fixtures.pendingChanges.create({
      type: "update",
      loo_id: other.id,
      payload: { notes: "Suggested by an account" },
      submitted_by: "queued-contributor",
      submitter_sub: "auth0|queued-contributor",
    });

    // The queue still shows it, and approving it applies it. Newest first: the shared
    // database may hold older changes than this one.
    const page = await callApi("/admin/pending?order=newest", { headers: adminSessionHeaders() });
    expect(page.status).toBe(200);
    const html = await page.text();
    const card = cardFor(html, id);
    expect(card).toContain(`action="/admin/pending/${id}/reject"`);
    expect(card).toContain("<strong>Not signed in</strong>");
    const signedInCard = cardFor(html, signedIn.id);
    expect(signedInCard).toContain("<strong>queued-contributor</strong>");
    expect(signedInCard).not.toContain("Not signed in");

    const approve = await callApi(`/admin/pending/${id}/approve`, {
      method: "POST",
      headers: { ...adminSessionHeaders(), "content-type": "application/x-www-form-urlencoded" },
      body: "",
    });
    expect(approve.status).toBe(302);
    expect(approve.headers.get("location")).toBe("/admin/pending?notice=approved");
    const row = await getPrismaClient().toilets.findUnique({ where: { id: loo.id } });
    expect(row?.notes).toBe("Suggested before accounts were required");
    expect(row?.contributors.at(-1)).toBe("Anonymous");
  });
});

describe("contributing while Auth0's signing keys cannot be fetched", () => {
  /** An issuer whose JWKS fetch fails, as when Auth0 cannot be reached. */
  const OUTAGE_ENV = { AUTH0_ISSUER_BASE_URL: "http://127.0.0.1:9/" };

  beforeEach(() => {
    const guardedFetch = globalThis.fetch;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) =>
      new URL(input instanceof Request ? input.url : input.toString()).origin ===
      new URL(OUTAGE_ENV.AUTH0_ISSUER_BASE_URL).origin
        ? Promise.reject(new TypeError("fetch failed"))
        : guardedFetch(input, init),
    );
  });

  it("answers a caller who sent credentials 503 sign_in_unavailable, not a sign-in request", async () => {
    const credentials = [
      bearer({ sub: "auth0|outage-user" }),
      sessionHeaders({ sub: "auth0|outage-session" }),
    ];
    for (const headers of credentials) {
      for (const { name, send } of contributions) {
        const before = await pendingCount();
        const response = await send(headers, OUTAGE_ENV);
        expect(response.status, name).toBe(503);
        expect(response.headers.get("retry-after"), name).toBe("60");
        expect(await readJson<{ error: string }>(response), name).toMatchObject({
          error: "sign_in_unavailable",
        });
        expect(await pendingCount()).toBe(before);
      }
    }
  });

  it("still asks a caller who sent no credentials to sign in", async () => {
    for (const { send } of contributions) {
      await expectRefused(await send({}, OUTAGE_ENV));
    }
  });

  it("says the same in write-access", async () => {
    const response = await callApi(
      "/api/loos/write-access",
      { headers: bearer({ sub: "auth0|outage-user" }) },
      { env: OUTAGE_ENV },
    );
    expect(await readJson(response)).toEqual({
      direct: false,
      reason: "sign_in_unavailable",
      largeMovesDirect: false,
    });
  });
});
