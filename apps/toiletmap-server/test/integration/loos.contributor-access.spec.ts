/**
 * Contributing needs an account (src/services/contributor-access.ts): an add, edit, report or
 * restore from a caller who is not signed in is refused with 401 `sign_in_required` before its
 * body is read, whatever the SETTINGS KV namespace holds. Nothing is queued, the queued-write
 * limit is not spent and no moderation alert is sent. Verify stays open to everyone.
 * Changes queued earlier without an account stay reviewable. Read-only answering first, and
 * queue mode, are in loos.write-mode.spec.ts; signed-in callers in loos.trust.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __moderationAlertTestUtils } from "../../src/services/moderation-alert";
import { __writeModeTestUtils } from "../../src/services/write-mode";
import type { Env } from "../../src/types";
import { createCapturingExecutionContext } from "../helpers/worker";
import { getPrismaClient, getTestContext } from "./setup";
import { useAuth0ManagementStub } from "./utils/auth0-management";
import { createFixtureFactory } from "./utils/fixtures";
import { FakeKvNamespace } from "./utils/kv-fake";
import { expectRefused, looWrites } from "./utils/loo-writes";
import { approve, cardFor, queuePage } from "./utils/review-queue";
import { bearer, sessionHeaders, TEST_ORIGIN } from "./utils/session";
import { callApi, jsonRequest, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();

useAuth0ManagementStub();

beforeEach(() => {
  __writeModeTestUtils.reset();
  __moderationAlertTestUtils.reset();
});
afterEach(() => vi.restoreAllMocks());

const WEBHOOK = "https://hooks.slack.test/services/T000/B000/contributor-access";

/** A limiter that counts its calls: a refused write must never spend the queued-write limit. */
const countingLimiter = () => {
  const limit = vi.fn(async (_options: { key: string }) => ({ success: true }));
  return { limit, binding: { limit } as Env["RATE_LIMIT_ANON_WRITE"] };
};

const pendingCount = () => getPrismaClient().pending_change.count();

/**
 * What SETTINGS may hold. No key there lets anyone contribute without an account: a
 * `contributor_access` value left in KV from before (an older setting) has no effect.
 */
const settingsStates: [string, () => Partial<Env>][] = [
  ["no SETTINGS binding", () => ({ SETTINGS: undefined })],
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
  it.each(settingsStates)(
    "with %s, an edit from a caller who is not signed in is refused, and nothing is queued",
    async (_label, settings) => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const loo = await fixtures.loos.create({ notes: "Before" });
      const before = await pendingCount();
      await expectRefused(
        await callApi(`/api/loos/${loo.id}`, jsonRequest("PUT", { notes: "After" }), {
          env: settings(),
        }),
      );
      expect(await pendingCount()).toBe(before);
    },
  );

  it.each(looWrites)(
    "$route: refuses before the limiters, the alerts or the body",
    async ({ name, send }) => {
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const queued = countingLimiter();
      const signedIn = countingLimiter();
      const { ctx, settle } = createCapturingExecutionContext();
      const before = await pendingCount();

      const response = await send(
        {},
        {
          env: {
            RATE_LIMIT_ANON_WRITE: queued.binding,
            RATE_LIMIT_WRITE: signedIn.binding,
            MODERATION_SLACK_WEBHOOK: WEBHOOK,
          },
          ctx,
        },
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

  it("still answers a bearer token that fails to verify with a plain 401", async () => {
    // For another API: it fails to verify here, as an expired one does.
    const token = getTestContext().issueToken({ aud: "https://another-api.example" });
    for (const { name, send } of looWrites) {
      const response = await send({ Authorization: `Bearer ${token}` });
      expect(response.status, name).toBe(401);
      expect(await readJson<{ error?: string }>(response), name).not.toHaveProperty("error");
    }
  });

  it("says a cookie session whose access token no longer verifies has expired", async () => {
    const stale = getTestContext().issueToken({
      sub: "auth0|ended-session",
      aud: "https://another-api.example",
    });
    for (const { name, send } of looWrites) {
      const response = await send({ Cookie: `access_token=${stale}`, Origin: TEST_ORIGIN });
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
    const html = await queuePage("?order=newest");
    const card = cardFor(html, id);
    expect(card).toContain(`action="/admin/pending/${id}/reject"`);
    expect(card).toContain("<strong>Not signed in</strong>");
    const signedInCard = cardFor(html, signedIn.id);
    expect(signedInCard).toContain("<strong>queued-contributor</strong>");
    expect(signedInCard).not.toContain("Not signed in");

    const approved = await approve(id);
    expect(approved.status).toBe(302);
    expect(approved.headers.get("location")).toBe("/admin/pending?notice=approved");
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
      for (const { name, send } of looWrites) {
        const before = await pendingCount();
        const response = await send(headers, { env: OUTAGE_ENV });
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
    for (const { send } of looWrites) {
      await expectRefused(await send({}, { env: OUTAGE_ENV }));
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
