import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isConfirmedAdmin } from "../../src/auth/access";
import { __adminRoleTestUtils } from "../../src/auth/auth0-lookups";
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

  it.each([
    ["blocked as a string", { blocked: "true" }],
    ["blocked as a number", { blocked: 1 }],
    ["null", null],
    ["a list", [{ blocked: true }]],
  ])("is false for a body with %s", async (_label, body) => {
    expect(await clientAnswering(body).client.isUserBlocked("auth0|a")).toBe(false);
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

  it("is empty for an empty id or a body that is not a list", async () => {
    const { client, fetchImpl } = clientAnswering({ unexpected: true });
    expect(await client.getUserPermissions("")).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await client.getUserPermissions("auth0|abc")).toEqual([]);
  });

  it.each([
    ["a null entry", null],
    ["an entry that is not an object", "access:admin"],
    ["an entry without a name", { resource_server_identifier: "https://api.example" }],
    ["a name that is not a string", { permission_name: 7 }],
  ])("drops %s and keeps the readable ones", async (_label, entry) => {
    const readable = { permission_name: "access:admin", resource_server_identifier: "x" };
    expect(await clientAnswering([entry, readable]).client.getUserPermissions("auth0|a")).toEqual([
      readable,
    ]);
  });
});

describe("Auth0ManagementClient token", () => {
  it("fetches a client-credentials token once and reuses it", async () => {
    const { client, fetchImpl } = clientAnswering({ blocked: false });
    await client.isUserBlocked("auth0|a");
    await client.getUserPermissions("auth0|a");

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

describe("admin access with a permissions list that has an unreadable entry", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    __adminRoleTestUtils.clearPermissionCache();
    __adminRoleTestUtils.clearBlockedCache();
    __adminRoleTestUtils.clearManagementClientCache();
  });

  it("still grants admin from the readable access:admin entry", async () => {
    const permissions = [null, { permission_name: 7 }, { permission_name: "access:admin" }];
    vi.spyOn(Auth0ManagementClient, "fromEnv").mockReturnValue(clientAnswering(permissions).client);
    const env = {
      ENVIRONMENT: "production",
      AUTH0_ISSUER_BASE_URL: "https://auth.example/",
      AUTH0_MANAGEMENT_CLIENT_ID: "management-client",
      AUTH0_MANAGEMENT_CLIENT_SECRET: "secret",
    } as Env;
    const user = { sub: "auth0|admin", permissions: ["access:admin"] };
    const app = new Hono<AppEnv>();
    let allowed: boolean | undefined;
    app.get("/", async (c) => {
      allowed = await isConfirmedAdmin(c, user);
      return c.text("ok");
    });
    await app.request("/", {}, env);
    expect(allowed).toBe(true);
  });
});
