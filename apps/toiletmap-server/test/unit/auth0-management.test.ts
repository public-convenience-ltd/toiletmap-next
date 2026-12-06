import { describe, expect, it, vi } from "vitest";
import { Auth0ManagementClient, Auth0ManagementError } from "../../src/services/auth0/management";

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
});

describe("Auth0ManagementClient.getUser", () => {
  it("reads the user with a GET", async () => {
    const { client, fetchImpl } = clientAnswering({ user_id: "auth0|abc", name: "Sam" });
    expect(await client.getUser("auth0|abc")).toEqual({ user_id: "auth0|abc", name: "Sam" });

    const [input, init] = apiCalls(fetchImpl)[0];
    expect(new URL(String(input)).pathname).toBe("/api/v2/users/auth0%7Cabc");
    expect(init?.method).toBe("GET");
  });

  it("is null for an unknown user or an empty id, and throws on other errors", async () => {
    expect(await clientAnswering({}, 404).client.getUser("auth0|gone")).toBeNull();

    const { client, fetchImpl } = clientAnswering({});
    expect(await client.getUser("")).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();

    await expect(clientAnswering({}, 500).client.getUser("auth0|abc")).rejects.toBeInstanceOf(
      Auth0ManagementError,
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

  it("is empty for an empty id or a body that is not a list", async () => {
    const { client, fetchImpl } = clientAnswering({ unexpected: true });
    expect(await client.getUserPermissions("")).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await client.getUserPermissions("auth0|abc")).toEqual([]);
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
});
