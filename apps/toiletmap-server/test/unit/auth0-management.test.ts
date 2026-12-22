import { AUTH0_TIMEOUT_MS } from "@toiletmap/auth/fetch-timeout";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __adminRoleTestUtils, isBlocked } from "../../src/auth/auth0-lookups";
import { requireAdminRole } from "../../src/middleware/require-admin-role";
import { Auth0ManagementClient, Auth0ManagementError } from "../../src/services/auth0/management";
import type { AppEnv, Env } from "../../src/types";

const isTokenRequest = (input: RequestInfo | URL) => String(input).endsWith("/oauth/token");

/**
 * A client whose Management API answers every `/api/v2` request with `body`
 * (and `status`), and whose token endpoint hands out `management-token`.
 */
const clientAnswering = (body: unknown, status = 200) => {
  const fetchImpl = vi.fn((input: RequestInfo | URL, _init?: RequestInit) =>
    Promise.resolve(
      isTokenRequest(input)
        ? Response.json({ access_token: "management-token", expires_in: 3600 })
        : Response.json(body, { status }),
    ),
  );
  const client = new Auth0ManagementClient({
    // A unique issuer per client keeps the module's token cache out of the way.
    issuerBaseUrl: `https://auth-${crypto.randomUUID()}.example`,
    clientId: "management-client",
    clientSecret: "secret",
    fetchImpl,
  });
  return { client, fetchImpl };
};

/** The Management API calls made, without the token requests. */
const apiCalls = (fetchImpl: ReturnType<typeof clientAnswering>["fetchImpl"]) =>
  fetchImpl.mock.calls.filter(([input]) => !isTokenRequest(input));

describe("Auth0ManagementClient.isUserBlocked", () => {
  it("requests only the blocked field for that user", async () => {
    const { client, fetchImpl } = clientAnswering({ blocked: true });
    expect(await client.isUserBlocked("auth0|abc")).toBe(true);

    const url = new URL(String(fetchImpl.mock.calls.at(-1)?.[0]));
    expect(url.pathname).toBe("/api/v2/users/auth0%7Cabc");
    expect(url.searchParams.get("fields")).toBe("blocked");
    expect(url.searchParams.get("include_fields")).toBe("true");
  });

  it("is false when Auth0 omits blocked or reports it false", async () => {
    expect(await clientAnswering({}).client.isUserBlocked("auth0|a")).toBe(false);
    expect(await clientAnswering({ blocked: false }).client.isUserBlocked("auth0|b")).toBe(false);
  });

  it("throws rather than guessing when the lookup fails", async () => {
    await expect(
      clientAnswering({ message: "Not found" }, 404).client.isUserBlocked("auth0|gone"),
    ).rejects.toBeInstanceOf(Auth0ManagementError);
    await expect(clientAnswering({}).client.isUserBlocked("")).rejects.toThrow();
  });

  // Once read as "not blocked"; an answer of the wrong shape is a failed lookup instead.
  it.each([
    ["blocked as a string", { blocked: "true" }],
    ["blocked as a number", { blocked: 1 }],
    ["null", null],
    ["a list", [{ blocked: true }]],
    ["a string", "blocked"],
  ])("throws for a body that is %s", async (_label, body) => {
    await expect(clientAnswering(body).client.isUserBlocked("auth0|a")).rejects.toThrow(
      new Auth0ManagementError("Auth0 Management API user response is malformed"),
    );
  });
});

describe("Auth0ManagementClient.getUserPermissions", () => {
  it("reads the user's permissions with a GET", async () => {
    const permissions = [
      { permission_name: "access:admin", resource_server_identifier: "https://api.example" },
    ];
    const { client, fetchImpl } = clientAnswering(permissions);
    expect(await client.getUserPermissions("auth0|abc")).toEqual(permissions);

    const [input, init] = apiCalls(fetchImpl)[0];
    expect(new URL(String(input)).pathname).toBe("/api/v2/users/auth0%7Cabc/permissions");
    expect(init?.method).toBe("GET");
  });

  it("is empty for an empty id, without a request", async () => {
    const { client, fetchImpl } = clientAnswering([]);
    expect(await client.getUserPermissions("")).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("is empty for an empty list: the user has no permissions", async () => {
    expect(await clientAnswering([]).client.getUserPermissions("auth0|abc")).toEqual([]);
  });

  // Once read as "no permissions"; an answer of the wrong shape is a failed lookup instead.
  it.each([
    ["an object", { unexpected: true }],
    ["a wrapped list", { permissions: [] }],
    ["a string", "access:admin"],
    ["null", null],
  ])("throws for a body that is %s", async (_label, body) => {
    await expect(clientAnswering(body).client.getUserPermissions("auth0|a")).rejects.toThrow(
      new Auth0ManagementError("Auth0 Management API permissions response is malformed"),
    );
  });

  // One unreadable entry means the answer is not understood, so none of it is trusted.
  it.each([
    ["a null entry", null],
    ["an entry that is not an object", "access:admin"],
    ["an entry without a name", { resource_server_identifier: "https://api.example" }],
    ["a name that is not a string", { permission_name: 7 }],
  ])("throws for a list with %s", async (_label, entry) => {
    const readable = { permission_name: "access:admin", resource_server_identifier: "x" };
    await expect(
      clientAnswering([entry, readable]).client.getUserPermissions("auth0|a"),
    ).rejects.toBeInstanceOf(Auth0ManagementError);
  });
});

describe("Auth0ManagementClient token", () => {
  it("fetches a client-credentials token once and reuses it", async () => {
    const { client, fetchImpl } = clientAnswering({ blocked: false });
    await client.isUserBlocked("auth0|a");
    // The same body is not a permissions list, so this lookup fails; it still used the token.
    await expect(client.getUserPermissions("auth0|a")).rejects.toBeInstanceOf(Auth0ManagementError);

    const tokenCalls = fetchImpl.mock.calls.filter(([input]) => isTokenRequest(input));
    expect(tokenCalls).toHaveLength(1);
    const body = JSON.parse(String(tokenCalls[0][1]?.body));
    expect(body).toMatchObject({
      grant_type: "client_credentials",
      client_id: "management-client",
      client_secret: "secret",
    });
    expect(body.audience).toMatch(/\/api\/v2\/$/);

    for (const [, init] of apiCalls(fetchImpl)) {
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer management-token");
    }
  });

  it("fetches a new token and retries once when the API answers 401", async () => {
    let apiCallCount = 0;
    const fetchImpl = vi.fn((input: RequestInfo | URL) => {
      if (isTokenRequest(input)) {
        return Promise.resolve(Response.json({ access_token: "token", expires_in: 3600 }));
      }
      apiCallCount += 1;
      return Promise.resolve(
        apiCallCount === 1
          ? Response.json({ message: "Expired" }, { status: 401 })
          : Response.json({ blocked: true }),
      );
    });
    const client = new Auth0ManagementClient({
      issuerBaseUrl: `https://auth-${crypto.randomUUID()}.example`,
      clientId: "management-client",
      clientSecret: "secret",
      fetchImpl,
    });

    expect(await client.isUserBlocked("auth0|a")).toBe(true);
    expect(apiCallCount).toBe(2);
    expect(fetchImpl.mock.calls.filter(([input]) => isTokenRequest(input))).toHaveLength(2);
  });

  it("throws when the token request fails", async () => {
    const fetchImpl = vi.fn(() =>
      Promise.resolve(Response.json({ error: "access_denied" }, { status: 403 })),
    );
    const client = new Auth0ManagementClient({
      issuerBaseUrl: `https://auth-${crypto.randomUUID()}.example`,
      clientId: "management-client",
      clientSecret: "secret",
      fetchImpl,
    });
    await expect(client.getUserPermissions("auth0|a")).rejects.toBeInstanceOf(Auth0ManagementError);
  });

  /** Rejects only when the request's signal aborts, as a real fetch that never answers does. */
  const never = (_input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      );
    });

  it.each([
    ["the token request", (_input: RequestInfo | URL) => true],
    ["the API call", (input: RequestInfo | URL) => !isTokenRequest(input)],
  ])("fails as an Auth0ManagementError when %s never answers", async (_label, hangs) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const fetchImpl = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
        hangs(input)
          ? never(input, init)
          : Promise.resolve(Response.json({ access_token: "token", expires_in: 3600 })),
      );
      const client = new Auth0ManagementClient({
        issuerBaseUrl: `https://auth-${crypto.randomUUID()}.example`,
        clientId: "management-client",
        clientSecret: "secret",
        fetchImpl,
      });
      const lookup = client.isUserBlocked("auth0|a");
      const failed = expect(lookup).rejects.toBeInstanceOf(Auth0ManagementError);
      await vi.waitFor(() =>
        expect(fetchImpl.mock.calls.some(([input]) => hangs(input))).toBe(true),
      );
      await vi.advanceTimersByTimeAsync(AUTH0_TIMEOUT_MS);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });

  /**
   * A client whose token endpoint answers `tokenBody` (a string is sent as the raw body);
   * the API answers not blocked.
   */
  const clientWithToken = (tokenBody: unknown) => {
    const fetchImpl = vi.fn((input: RequestInfo | URL) =>
      Promise.resolve(
        !isTokenRequest(input)
          ? Response.json({ blocked: false })
          : typeof tokenBody === "string"
            ? new Response(tokenBody)
            : Response.json(tokenBody),
      ),
    );
    const client = new Auth0ManagementClient({
      issuerBaseUrl: `https://auth-${crypto.randomUUID()}.example`,
      clientId: "management-client",
      clientSecret: "secret",
      fetchImpl,
    });
    const tokenRequests = () =>
      fetchImpl.mock.calls.filter(([input]) => isTokenRequest(input)).length;
    return { client, tokenRequests };
  };

  it.each([
    ["no access_token", { expires_in: 3600 }],
    ["an empty access_token", { access_token: "", expires_in: 3600 }],
    ["an access_token that is not a string", { access_token: 42, expires_in: 3600 }],
    ["null", null],
  ])("throws when the token response has %s", async (_label, body) => {
    await expect(clientWithToken(body).client.isUserBlocked("auth0|a")).rejects.toThrow(
      new Auth0ManagementError("Auth0 management token response missing access_token"),
    );
  });

  /** Checks the token is reused 10 seconds before `seconds` and fetched again at `seconds`. */
  const expectTokenKeptFor = async (tokenBody: unknown, seconds: number) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { client, tokenRequests } = clientWithToken(tokenBody);
      const start = Date.now();
      await client.isUserBlocked("auth0|a");
      vi.setSystemTime(start + (seconds - 10) * 1000);
      await client.isUserBlocked("auth0|a");
      expect(tokenRequests()).toBe(1);
      vi.setSystemTime(start + seconds * 1000);
      await client.isUserBlocked("auth0|a");
      expect(tokenRequests()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  };

  it("keeps a token until 30 seconds before it expires", async () => {
    await expectTokenKeptFor({ access_token: "token", expires_in: 3600 }, 3570);
  });

  it.each([
    ["no expires_in", { access_token: "token" }],
    ["an expires_in that is not a number", { access_token: "token", expires_in: "3600" }],
    ["an expires_in too large to be finite", '{"access_token":"token","expires_in":1e999}'],
  ])("keeps a token with %s for 30 seconds", async (_label, body) => {
    await expectTokenKeptFor(body, 30);
  });
});

/**
 * Admin access, through the admin gate, when Auth0's permissions answer is of the wrong
 * shape: a failed lookup, as in an outage. The last good permissions are kept for the grace
 * period, the session is never cleared, and the answer is never cached.
 */
describe("admin access when the permissions answer has the wrong shape", () => {
  const ADMIN_PERMISSIONS = [{ permission_name: "access:admin" }];
  const MINUTE = 60 * 1000;

  const env = {
    ENVIRONMENT: "production",
    AUTH0_ISSUER_BASE_URL: "https://auth.example/",
    AUTH0_MANAGEMENT_CLIENT_ID: "management-client",
    AUTH0_MANAGEMENT_CLIENT_SECRET: "secret",
  } as Env;

  /** The admin gate behind a Management API whose permissions answer is `answer.body`. */
  const setUp = () => {
    const answer: { body: unknown } = { body: ADMIN_PERMISSIONS };
    const fetchImpl = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (isTokenRequest(input)) {
        return Promise.resolve(Response.json({ access_token: "token", expires_in: 3600 }));
      }
      return Promise.resolve(
        Response.json(url.includes("/permissions") ? answer.body : { blocked: false }),
      );
    });
    const client = new Auth0ManagementClient({
      issuerBaseUrl: `https://auth-${crypto.randomUUID()}.example`,
      clientId: "management-client",
      clientSecret: "secret",
      fetchImpl,
    });
    vi.spyOn(Auth0ManagementClient, "fromEnv").mockReturnValue(client);

    const app = new Hono<AppEnv>();
    app.use("*", async (c, next) => {
      c.set("user", { sub: "auth0|admin", permissions: ["access:admin"] });
      await next();
    });
    app.use(
      "*",
      requireAdminRole({ unauthorizedResponse: (c, reason) => c.json({ reason }, 403) }),
    );
    app.get("/", (c) => c.text("ok"));

    const permissionLookups = () =>
      fetchImpl.mock.calls.filter(([input]) => String(input).includes("/permissions")).length;
    return { answer, request: () => app.request("/", {}, env), permissionLookups };
  };

  /** Whether the response clears the session cookies (`requireAdminRole` on a confirmed denial). */
  const clearsSession = (res: Response) =>
    (res.headers.get("set-cookie") ?? "").includes("access_token=");

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    __adminRoleTestUtils.clearPermissionCache();
    __adminRoleTestUtils.clearBlockedCache();
    __adminRoleTestUtils.clearManagementClientCache();
  });

  it.each([
    ["an object", { unexpected: true }],
    ["a string", "access:admin"],
    ["null", null],
    ["a wrapped list", { permissions: [] }],
    ["a list with an unreadable entry", [null, { permission_name: "access:admin" }]],
  ])("keeps the last good permissions for %s, then cannot confirm", async (_label, body) => {
    const { answer, request, permissionLookups } = setUp();
    const start = Date.now();
    expect((await request()).status).toBe(200);

    // The cached answer has run out; Auth0 now answers with the wrong shape.
    answer.body = body;
    vi.setSystemTime(start + 2 * MINUTE);
    const withinGrace = await request();
    expect(withinGrace.status).toBe(200);
    expect(clearsSession(withinGrace)).toBe(false);

    // Not cached: the next request asks Auth0 again.
    const lookups = permissionLookups();
    await request();
    expect(permissionLookups()).toBe(lookups + 1);

    // Past the grace period: access cannot be confirmed, and the session is kept.
    vi.setSystemTime(start + 10 * MINUTE);
    const afterGrace = await request();
    expect(afterGrace.status).toBe(403);
    expect(await afterGrace.json()).toEqual({ reason: "unreachable" });
    expect(clearsSession(afterGrace)).toBe(false);

    // The wrong shape never replaced the last good answer: a good one is believed again.
    answer.body = ADMIN_PERMISSIONS;
    expect((await request()).status).toBe(200);
  });

  it("reads an empty list as no permissions: denied, and the session cleared", async () => {
    const { answer, request } = setUp();
    answer.body = [];
    const res = await request();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ reason: "not_admin" });
    expect(clearsSession(res)).toBe(true);
  });
});

describe("block status when Auth0's user answer has the wrong shape", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    __adminRoleTestUtils.clearBlockedCache();
    __adminRoleTestUtils.clearManagementClientCache();
  });

  it.each([
    ["null", null],
    ["a list", []],
    ["blocked as a string", { blocked: "false" }],
  ])("is unknown (null), not 'not blocked', for %s", async (_label, body) => {
    vi.spyOn(Auth0ManagementClient, "fromEnv").mockReturnValue(clientAnswering(body).client);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const env = {
      ENVIRONMENT: "production",
      AUTH0_ISSUER_BASE_URL: "https://auth.example/",
      AUTH0_MANAGEMENT_CLIENT_ID: "management-client",
      AUTH0_MANAGEMENT_CLIENT_SECRET: "secret",
    } as Env;
    expect(await isBlocked(env, "auth0|a")).toBeNull();
  });
});
