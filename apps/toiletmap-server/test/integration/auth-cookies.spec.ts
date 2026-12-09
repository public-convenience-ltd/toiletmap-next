import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getTestContext } from "./setup";
import { cleanupManager } from "./utils/cleanup";
import type { QueuedBody } from "./utils/response-types";
import { sessionCookie, TEST_ORIGIN } from "./utils/session";
import { callApi, jsonRequest, readJson } from "./utils/test-client";

/** A create body the route refuses (400) after its rate limiters: nothing is written. */
const INVALID_CREATE = { openingTimes: [["invalid"]] };
const USER_WRITE_KEY = "write:user:";

/**
 * Who the API (optional auth on `/api/*`) thinks the caller is: the account a
 * create is rate-limited under. A signed-in create passes the per-user write
 * limiter, whose key names the account; an anonymous one never reaches the
 * write limiters at all (null).
 */
const whoAmI = async (headers: Record<string, string>, env = {}) => {
  const limit = vi.fn(async (_options: { key: string }) => ({ success: true }));
  const response = await callApi(
    "/api/loos",
    jsonRequest("POST", INVALID_CREATE, { Origin: TEST_ORIGIN, ...headers }),
    { env: { ...env, RATE_LIMIT_WRITE: { limit } } },
  );
  expect(response.status).toBe(400);
  if (limit.mock.calls.length === 0) return { response, sub: null };
  const key = limit.mock.calls
    .map(([options]) => options.key)
    .find((candidate) => candidate.startsWith(USER_WRITE_KEY));
  expect(key, "a signed-in create is limited under its account").toBeDefined();
  return { response, sub: key?.slice(USER_WRITE_KEY.length) ?? null };
};

/**
 * The admin's access-denied page, which greets a signed-in non-admin by the
 * session's profile ("Hi <name, else nickname>", "signed in as <email>").
 */
const deniedPage = async (cookie: string) => {
  const response = await callApi("/admin", { headers: { Cookie: cookie } });
  expect(response.status).toBe(403);
  return response.text();
};

describe("Authentication via Cookies", () => {
  it("authenticates a session by its access token", async () => {
    const { issueToken } = getTestContext();
    const { sub } = await whoAmI({ Cookie: `access_token=${issueToken()}` });
    expect(sub).toBe("auth0|integration-test-user");
  });

  it("does not accept an id_token as a credential (the access token failed)", async () => {
    const { issueToken } = getTestContext();
    const idToken = issueToken({ aud: process.env.AUTH0_CLIENT_ID });
    const { response, sub } = await whoAmI({
      Cookie: `id_token=${idToken}; access_token=not-a-token`,
    });
    expect(sub).toBeNull();
    // The broken session is cleared.
    expect(response.headers.get("set-cookie")).toContain("access_token=;");
  });

  it("does not accept an id_token sent as the access token", async () => {
    const { issueToken } = getTestContext();
    const idToken = issueToken({ aud: process.env.AUTH0_CLIENT_ID });
    const { sub } = await whoAmI({ Cookie: `access_token=${idToken}` });
    expect(sub).toBeNull();
  });

  it("takes the profile from the verified id_token and ignores a user_info cookie", async () => {
    const { issueToken } = getTestContext();
    const sub = "auth0|profile-user";
    const cookie = sessionCookie({
      sub,
      profile: { name: "Łukasz Ŵyn", nickname: "łukasz", email: "lukasz@example.com" },
    });
    const forged = Buffer.from(
      JSON.stringify({ sub, name: "Someone Else", nickname: "spoofed" }),
    ).toString("base64");
    expect((await whoAmI({ Cookie: `${cookie}; user_info=${forged}` })).sub).toBe(sub);

    const page = await deniedPage(`${cookie}; user_info=${forged}`);
    expect(page).toContain("Hi Łukasz Ŵyn,");
    expect(page).toContain("signed in as <strong>lukasz@example.com</strong>");

    // The page shows the nickname only when there is no name, so neither token carries one.
    const accessToken = issueToken({ sub, name: "" });
    const idToken = issueToken({
      sub,
      name: "",
      nickname: "łukasz",
      aud: process.env.AUTH0_CLIENT_ID,
    });
    const nicknamePage = await deniedPage(
      `id_token=${idToken}; access_token=${accessToken}; user_info=${forged}`,
    );
    expect(nicknamePage).toContain("Hi łukasz,");

    for (const text of [page, nicknamePage]) {
      expect(text).not.toContain("Someone Else");
      expect(text).not.toContain("spoofed");
    }
  });

  it("ignores the profile of an id_token that belongs to someone else", async () => {
    const { issueToken } = getTestContext();
    const accessToken = issueToken({ sub: "auth0|real-user", name: "Real User" });
    const idToken = issueToken({
      sub: "auth0|other-user",
      name: "Other User",
      aud: process.env.AUTH0_CLIENT_ID,
    });
    const cookie = `access_token=${accessToken}; id_token=${idToken}`;
    expect((await whoAmI({ Cookie: cookie })).sub).toBe("auth0|real-user");
    const page = await deniedPage(cookie);
    expect(page).toContain("signed in as <strong>");
    expect(page).not.toContain("Other User");
  });

  it("refuses an access token whose audience is a delimited string", async () => {
    const { issueToken } = getTestContext();
    const apiAudience = process.env.AUTH0_AUDIENCE as string;
    for (const aud of [
      `${apiAudience},https://example.auth0.com/userinfo`,
      `${apiAudience} https://example.auth0.com/userinfo`,
    ]) {
      const { sub } = await whoAmI({ Cookie: `access_token=${issueToken({ aud })}` });
      expect(sub).toBeNull();
    }
  });

  it("accepts access_token cookies when the audience claim is an array", async () => {
    const { issueToken } = getTestContext();
    const apiAudience = process.env.AUTH0_AUDIENCE as string;
    const accessToken = issueToken({ aud: [apiAudience, "https://example.auth0.com/userinfo"] });
    const { sub } = await whoAmI({ Cookie: `access_token=${accessToken}` });
    expect(sub).toBe("auth0|integration-test-user");
  });

  it("refuses every token when no audience is configured", async () => {
    const { issueToken } = getTestContext();
    const response = await callApi(
      "/api/loos",
      jsonRequest("POST", {}, { Authorization: `Bearer ${issueToken()}` }),
      { env: { AUTH0_AUDIENCE: "" } },
    );
    expect(response.status).toBe(401);
  });

  it("redirects the admin to sign in and clears a session that does not verify", async () => {
    const { issueToken } = getTestContext();
    const idToken = issueToken({ aud: "wrong-audience" });

    const response = await callApi(
      "/admin",
      jsonRequest("GET", undefined, {
        Cookie: `id_token=${idToken}; access_token=dummy`,
      }),
    );

    expect(response.status).toBe(302);
    const setCookie = response.headers.get("set-cookie");
    expect(setCookie).toBeTruthy();
    expect(setCookie).toContain("id_token=;");
    expect(setCookie).toContain("access_token=;");
  });
});

describe("Auth0 signing keys unavailable", () => {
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
  afterEach(() => vi.restoreAllMocks());

  it("treats a bearer token as anonymous on optional-auth routes", async () => {
    const { issueToken } = getTestContext();
    const { sub } = await whoAmI({ Authorization: `Bearer ${issueToken()}` }, OUTAGE_ENV);
    expect(sub).toBeNull();
  });

  it("queues a write instead of refusing it or applying it", async () => {
    const { issueToken } = getTestContext();
    const response = await callApi(
      "/api/loos",
      jsonRequest(
        "POST",
        { name: "JWKS outage loo", location: { lat: 57.1, lng: -4.2 } },
        { Authorization: `Bearer ${issueToken()}` },
      ),
      { env: OUTAGE_ENV },
    );
    expect(response.status).toBe(202);
    const body = await readJson<QueuedBody>(response);
    cleanupManager.trackPendingChange(body.id);
    expect(body.queued).toBe(true);
  });

  it("still refuses the admin, without clearing the session", async () => {
    const response = await callApi(
      "/admin",
      { headers: { Cookie: sessionCookie({ sub: "auth0|admin", permissions: ["access:admin"] }) } },
      { env: OUTAGE_ENV },
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/admin/login");
    expect(response.headers.get("set-cookie") ?? "").not.toContain("access_token=;");
  });
});

describe("CSRF: cookie-authenticated API writes must be same-origin", () => {
  const cookie = () => sessionCookie({ sub: "auth0|csrf-user" });
  /** An invalid body: a request that gets past the CSRF check is refused with 400. */
  const INVALID_BODY = { openingTimes: [["invalid"]] };

  it.each([
    ["another origin", { Origin: "https://evil.example" }],
    ["a same-site preview origin", { Origin: "https://evil-toiletmap-client.integration.test" }],
    ["a null Origin", { Origin: "null" }],
    ["Sec-Fetch-Site: cross-site", { "Sec-Fetch-Site": "cross-site" }],
    ["Sec-Fetch-Site: same-site", { "Sec-Fetch-Site": "same-site" }],
    ["neither Origin nor Sec-Fetch-Site", {}],
  ])("refuses %s with 403 JSON", async (_label, headers) => {
    for (const [method, path] of [
      ["POST", "/api/loos"],
      ["PUT", "/api/loos/aaaaaaaaaaaaaaaaaaaaaaaa"],
      ["POST", "/api/loos/aaaaaaaaaaaaaaaaaaaaaaaa/report"],
      ["POST", "/api/feedback"],
    ] as const) {
      const response = await callApi(
        path,
        jsonRequest(method, INVALID_BODY, { Cookie: cookie(), ...headers }),
      );
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(await response.json()).toMatchObject({ error: "csrf" });
    }
  });

  it.each([
    ["a same-origin Origin", { Origin: TEST_ORIGIN }],
    ["Sec-Fetch-Site: same-origin", { "Sec-Fetch-Site": "same-origin" }],
  ])("accepts %s", async (_label, headers) => {
    const response = await callApi(
      "/api/loos",
      jsonRequest("POST", INVALID_BODY, { Cookie: cookie(), ...headers }),
    );
    expect(response.status).toBe(400);
  });

  it("does not check bearer-token requests (they ignore cookies)", async () => {
    const { issueToken } = getTestContext();
    const response = await callApi(
      "/api/loos",
      jsonRequest("POST", INVALID_BODY, {
        Authorization: `Bearer ${issueToken()}`,
        Cookie: cookie(),
        Origin: "https://evil.example",
      }),
    );
    expect(response.status).toBe(400);
  });

  it("does not check requests without session cookies (anonymous, e.g. the Flutter app)", async () => {
    const response = await callApi(
      "/api/loos",
      jsonRequest("POST", INVALID_BODY, { Origin: "https://evil.example" }),
    );
    expect(response.status).toBe(400);
  });

  it("does not check reads", async () => {
    const response = await callApi("/api/areas", {
      headers: { Cookie: cookie(), Origin: "https://evil.example" },
    });
    expect(response.status).toBe(200);
  });
});
