import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app";
import { __adminRoleTestUtils } from "../../src/auth/auth0-lookups";
import { ADMIN_PERMISSION } from "../../src/common/permissions";
import { requireAdminRole } from "../../src/middleware/require-admin-role";
import * as prismaModule from "../../src/prisma";
import { Auth0ManagementClient } from "../../src/services/auth0/management";
import { FeedbackService } from "../../src/services/feedback/feedback.service";
import { LooService } from "../../src/services/loo";
import type { LooResponse, ReportResponse } from "../../src/services/loo/types";
import type { AppVariables, Env, RequestUser } from "../../src/types";
import { getTestContext } from "../integration/setup";
import { createTestHyperdrive } from "../integration/utils/env";

/** The public site, where the admin's add and edit links go. */
const SITE_ORIGIN = "https://site.example";

const buildEnv = (): Env => ({
  TEST_HYPERDRIVE: createTestHyperdrive(),
  HYPERDRIVE: createTestHyperdrive(),
  AUTH0_ISSUER_BASE_URL: process.env.AUTH0_ISSUER_BASE_URL ?? "https://example.auth0.com/",
  AUTH0_AUDIENCE: process.env.AUTH0_AUDIENCE ?? "https://api.toiletmap.org.uk",
  AUTH0_CLIENT_ID: process.env.AUTH0_CLIENT_ID ?? "test-client-id",
  AUTH0_CLIENT_SECRET: process.env.AUTH0_CLIENT_SECRET ?? "test-client-secret",
  AUTH0_SCOPE: process.env.AUTH0_SCOPE ?? "openid profile email",
  AUTH0_REDIRECT_URI: process.env.AUTH0_REDIRECT_URI ?? "http://localhost:8787/admin/callback",
  AUTH0_MANAGEMENT_CLIENT_ID:
    process.env.AUTH0_MANAGEMENT_CLIENT_ID ?? `test-management-client-${randomUUID()}`,
  AUTH0_MANAGEMENT_CLIENT_SECRET:
    process.env.AUTH0_MANAGEMENT_CLIENT_SECRET ?? "test-management-secret",
  RATE_LIMIT_READ: { limit: vi.fn().mockResolvedValue({ success: true }) },
  RATE_LIMIT_WRITE: { limit: vi.fn().mockResolvedValue({ success: true }) },
  RATE_LIMIT_ADMIN: { limit: vi.fn().mockResolvedValue({ success: true }) },
  RATE_LIMIT_AUTH: { limit: vi.fn().mockResolvedValue({ success: true }) },
  RATE_LIMIT_ANON_WRITE: { limit: vi.fn().mockResolvedValue({ success: true }) },
  PUBLIC_SITE_URL: SITE_ORIGIN,
});

/**
 * Stands in for the Prisma client in tests that mock every service call.
 * It has no models, so an unmocked query fails loudly instead of hitting the database.
 */
const stubPrismaClient = {} as prismaModule.PrismaClientInstance;

let env: Env;
let app: ReturnType<typeof createApp>;
let mockGetUserPermissions: ReturnType<typeof vi.fn>;
let mockIsUserBlocked: ReturnType<typeof vi.fn>;

type SessionOptions = {
  permissions?: string[] | null;
  sub?: string;
};

const buildSessionCookie = (options?: SessionOptions, activeEnv: Env | undefined = env) => {
  if (!activeEnv) {
    throw new Error("Test env is not initialised");
  }
  const { issueToken } = getTestContext();
  const hasCustomPermissions = options ? Object.hasOwn(options, "permissions") : false;
  const permissions = hasCustomPermissions ? (options?.permissions ?? null) : [ADMIN_PERMISSION];
  const sub = options?.sub ?? "auth0|test-user";
  const claims: Record<string, unknown> = { sub };
  if (permissions !== null) {
    claims.permissions = permissions;
  }
  const accessToken = issueToken(claims);
  // The profile (name, email) comes from the verified id_token.
  const idToken = issueToken({
    ...claims,
    aud: activeEnv.AUTH0_CLIENT_ID,
    email: "admin@example.com",
    name: "Test Admin",
    nickname: "Testy",
  });

  return `id_token=${idToken}; access_token=${accessToken}`;
};

/** `app.request("/admin/...")` resolves against this origin. */
const ADMIN_ORIGIN = "http://localhost";

/**
 * Session cookies plus a same-origin `Origin`, as a browser sends on the
 * admin's own form posts (cookie-authenticated POSTs need it).
 */
const authenticatedHeaders = (options?: SessionOptions, customEnv?: Env) => ({
  Cookie: buildSessionCookie(options, customEnv ?? env),
  Origin: ADMIN_ORIGIN,
});

/**
 * A stand-in Auth0 Management client: the signed-in admin keeps access:admin
 * (`mockGetUserPermissions`) and nobody is blocked.
 */
const managementClientMock = () =>
  ({
    getUserPermissions: mockGetUserPermissions,
    isUserBlocked: mockIsUserBlocked,
  }) as unknown as Auth0ManagementClient;

const jsonResponse = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });

const resolveUrl = (input: Parameters<typeof fetch>[0]) => {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  if (typeof Request !== "undefined" && input instanceof Request) {
    return input.url;
  }
  if (typeof input === "object" && input && "url" in input) {
    return (input as Request).url;
  }
  return String(input);
};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const mockApiResponses = () => {
  const searchResponse = {
    data: [
      {
        id: "loo_123",
        name: "Test Loo",
        area: [{ name: "Test Borough" }],
        geohash: "gcpvj0",
        active: true,
        verifiedAt: new Date().toISOString(),
        accessible: true,
        babyChange: false,
        noPayment: true,
        radar: false,
        updatedAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        contributorsCount: 2,
        openingTimes: null,
      },
    ],
    count: 1,
    total: 1,
    page: 1,
    pageSize: 25,
    hasMore: false,
  };

  // Store original fetch to pass through JWKS requests
  const originalFetch = globalThis.fetch;

  vi.spyOn(globalThis, "fetch").mockImplementation((input, init?) => {
    const url = resolveUrl(input);

    // Pass through JWKS requests to the test auth server
    if (url.includes("/.well-known/jwks.json")) {
      return originalFetch(input, init);
    }

    if (url.includes("/api/loos/search")) {
      return Promise.resolve(jsonResponse(searchResponse));
    }
    return Promise.resolve(jsonResponse({ message: "Not found" }, 404));
  });
};

beforeEach(() => {
  __adminRoleTestUtils.clearPermissionCache();
  __adminRoleTestUtils.clearBlockedCache();
  __adminRoleTestUtils.clearManagementClientCache();
  env = buildEnv();
  mockGetUserPermissions = vi.fn().mockResolvedValue([
    {
      permission_name: ADMIN_PERMISSION,
      resource_server_identifier: env.AUTH0_AUDIENCE,
    },
  ]);
  mockIsUserBlocked = vi.fn().mockResolvedValue(false);
  vi.spyOn(Auth0ManagementClient, "fromEnv").mockReturnValue(managementClientMock());
  app = createApp(env);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** The opening <a ...>...</a> of the first link to exactly `href`, or "" when there is none. */
const linkTo = (html: string, href: string) => {
  const escaped = href.replace(/&/g, "&amp;");
  const match = new RegExp(`<a[^>]*href="${escapeRegExp(escaped)}"[^>]*>[\\s\\S]*?</a>`).exec(html);
  return match?.[0] ?? "";
};

/** Mocks the services behind GET /admin/loos/:id for one toilet. */
const mockLooDetail = (overrides: Partial<LooResponse> = {}) => {
  const now = new Date().toISOString();
  const mockLoo: LooResponse = {
    id: "1e1a6eb93a725687459ff4cf",
    name: "Central Park Loo",
    area: [{ name: "Central Borough", type: "district" }],
    createdAt: now,
    updatedAt: now,
    verifiedAt: null,
    reports: [],
    contributorsCount: 1,
    geohash: "gcpvj0",
    accessible: true,
    active: true,
    allGender: null,
    attended: null,
    automatic: null,
    babyChange: null,
    children: null,
    men: null,
    women: null,
    urinalOnly: null,
    notes: null,
    noPayment: true,
    paymentDetails: null,
    removalReason: null,
    removalCategory: null,
    duplicateOf: null,
    radar: null,
    openingTimes: null,
    location: { lat: 51.5, lng: -0.12 },
    ...overrides,
  };
  const mockReports: ReportResponse[] = [
    {
      id: "rep_1",
      contributor: "Testy",
      createdAt: now,
      verifiedAt: null,
      diff: null,
      geohash: null,
      accessible: null,
      active: null,
      allGender: null,
      attended: null,
      automatic: null,
      babyChange: null,
      children: null,
      men: null,
      women: null,
      urinalOnly: null,
      notes: null,
      noPayment: null,
      paymentDetails: null,
      removalReason: null,
      removalCategory: null,
      duplicateOf: null,
      radar: null,
      openingTimes: null,
      location: null,
    },
  ];

  vi.spyOn(prismaModule, "createPrismaClient").mockReturnValue(stubPrismaClient);
  const getById = vi.spyOn(LooService.prototype, "getById").mockResolvedValue(mockLoo);
  const getReports = vi.spyOn(LooService.prototype, "getReports").mockResolvedValue(mockReports);
  return { mockLoo, getById, getReports };
};

describe("Admin Routes", () => {
  it("should redirect to Auth0 login page when accessing /admin/login", async () => {
    const previewOrigin = "https://preview-123-toiletmap-server.gbtoiletmap.workers.dev";
    const res = await app.request(`${previewOrigin}/admin/login`, {}, env);
    expect(res.status).toBe(302);
    const location = res.headers.get("Location");
    expect(location).toBeTruthy();
    const redirectLocation = new URL(location as string);
    expect(redirectLocation.origin).toBe(new URL(env.AUTH0_ISSUER_BASE_URL).origin);
    expect(redirectLocation.searchParams.get("client_id")).toBe(env.AUTH0_CLIENT_ID);
    expect(redirectLocation.searchParams.get("redirect_uri")).toBe(
      `${previewOrigin}/admin/callback`,
    );
  });

  describe("the Overview", () => {
    /** The admin header's nav links, in order. */
    const navLinks = (html: string) => {
      const nav = /<nav aria-label="Admin">([\s\S]*?)<\/nav>/.exec(html)?.[1] ?? "";
      return [
        ...nav.matchAll(
          /<a[^>]*href="([^"]+)"[^>]*>[\s\S]*?<span class="admin-header__label">([^<]+)<\/span>/g,
        ),
      ].map((match) => [match[2], match[1]]);
    };

    it("renders at /admin with To do, Map health, Activity and Areas needing attention", async () => {
      const res = await app.request("/admin", { headers: authenticatedHeaders() }, env);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).toContain("<title>Overview - Toilet Map Admin</title>");
      for (const heading of ["To do", "Map health", "Activity", "Areas needing attention"]) {
        expect(text).toMatch(new RegExp(`<h2[^>]*>${heading}</h2>`));
      }
      expect(text).toContain("Waiting for review");
      expect(text).toContain("May be out of date");
      // The explorer lives at /admin/loos only.
      expect(text).not.toContain("loos-app-root");
      expect(text).not.toContain("loos-list.js");
    });

    it("is also at /admin/insights", async () => {
      const res = await app.request("/admin/insights", { headers: authenticatedHeaders() }, env);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("<title>Overview - Toilet Map Admin</title>");
    });

    it("has the nav Overview, Toilets, Pending, Feedback, with Overview current", async () => {
      const res = await app.request("/admin", { headers: authenticatedHeaders() }, env);
      const text = await res.text();
      expect(navLinks(text)).toEqual([
        ["Overview", "/admin"],
        ["Toilets", "/admin/loos"],
        ["Pending", "/admin/pending"],
        ["Feedback", "/admin/feedback"],
        ["Sign out", "/admin/logout"],
      ]);
      expect(text).toMatch(/<a class="header__link" href="\/admin" aria-current="page">/);
      expect(text).not.toContain("/admin/users");
    });

    it("says so, with a 503, when the numbers cannot be loaded", async () => {
      vi.spyOn(prismaModule, "createPrismaClient").mockReturnValue(stubPrismaClient);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const res = await app.request("/admin", { headers: authenticatedHeaders() }, env);
      expect(res.status).toBe(503);
      const text = await res.text();
      expect(text).toContain("The numbers could not be loaded");
      expect(text).not.toContain("Map health");
    });
  });

  it("tells browsers and shared caches to keep no admin response", async () => {
    for (const path of ["/admin", "/admin/loos", "/admin/pending", "/admin/feedback"]) {
      const res = await app.request(path, { headers: authenticatedHeaders() }, env);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("Cache-Control"), path).toBe("no-store");
    }
    const denied = await app.request(
      "/admin",
      { headers: authenticatedHeaders({ permissions: [] }) },
      env,
    );
    expect(denied.status).toBe(403);
    expect(denied.headers.get("Cache-Control")).toBe("no-store");
    for (const path of ["/admin", "/admin/login"]) {
      const res = await app.request(path, {}, env);
      expect(res.status, path).toBe(302);
      expect(res.headers.get("Cache-Control"), path).toBe("no-store");
    }
  });

  it("the access-denied page (the caller's own profile) is never cached", async () => {
    const res = await app.request(
      "/admin",
      { headers: authenticatedHeaders({ permissions: [] }) },
      env,
    );
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("You are currently signed in as <strong>admin@example.com");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("GET / names no one, even for a signed-in admin, and is never cached", async () => {
    const res = await app.request("/", { headers: authenticatedHeaders() }, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["service", "status", "timestamp"]);
    const text = JSON.stringify(body);
    for (const leak of ["auth0|test-user", "admin@example.com", "Test Admin", "Testy", "isAdmin"]) {
      expect(text).not.toContain(leak);
    }
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("GET / runs no auth: a bad token is not refused and a broken session is not cleared", async () => {
    for (const headers of [
      { Authorization: "Bearer not-a-token" } as Record<string, string>,
      { Cookie: "id_token=not-a-token; access_token=not-a-token" },
    ]) {
      const res = await app.request("/", { headers }, env);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(["service", "status", "timestamp"]);
      expect(res.headers.get("Set-Cookie")).toBeNull();
    }
  });

  it("should show an access denied page when the user is authenticated without admin role", async () => {
    const res = await app.request(
      "/admin",
      { headers: authenticatedHeaders({ permissions: [] }) },
      env,
    );
    expect(res.status).toBe(403);
    const text = await res.text();
    expect(text).toContain("Admin access required");
    expect(text).toContain("Switch account");
    // The admin's own "/" is the API health check, so "Return to Toilet Map" goes to the site.
    expect(linkTo(text, `${SITE_ORIGIN}/`)).toContain("Return to Toilet Map");
    expect(text).not.toContain('href="/"');
    expect(text).not.toContain("could not be checked");
  });

  describe("a failed sign-in (the OAuth callback)", () => {
    it("shows an admin page with the reason, a way to sign in again and no admin links", async () => {
      const res = await app.request("/admin/callback?code=abc", {}, env);
      expect(res.status).toBe(400);
      expect(res.headers.get("content-type")).toContain("text/html");
      const text = await res.text();
      expect(text).toContain("Sign-in failed");
      expect(text).toContain("Invalid authentication state");
      expect(linkTo(text, "/admin/login")).toContain("Sign in again");
      expect(linkTo(text, `${SITE_ORIGIN}/`)).toContain("Return to Toilet Map");
      expect(text).not.toContain('href="/admin/pending"');
      expect(text).not.toContain('href="/admin/logout"');
      expect(text).not.toContain('href="/"');
    });

    it("keeps the callback's status codes and fixed reasons", async () => {
      const state = "state-123";
      const missingNonce = await app.request(
        `/admin/callback?code=abc&state=${state}`,
        { headers: { Cookie: `auth_state=${state}` } },
        env,
      );
      expect(missingNonce.status).toBe(400);
      expect(await missingNonce.text()).toContain("Invalid authentication nonce");

      const missingCode = await app.request(
        `/admin/callback?state=${state}`,
        { headers: { Cookie: `auth_state=${state}; auth_nonce=nonce-123` } },
        env,
      );
      expect(missingCode.status).toBe(400);
      expect(await missingCode.text()).toContain("Missing authorization code");
    });

    /** The callback with matching state and nonce cookies, Auth0's token endpoint answering `body`. */
    /**
     * `body` is sent as JSON, or as it is when it is a Response. The JWKS goes to the test
     * auth server; anything else is a 404.
     */
    const exchangeAnswering = async (body: unknown) => {
      const originalFetch = globalThis.fetch;
      vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        const url = resolveUrl(input);
        if (url.includes("/.well-known/jwks.json")) return originalFetch(input, init);
        if (url.endsWith("/oauth/token")) {
          return Promise.resolve(body instanceof Response ? body : jsonResponse(body));
        }
        return Promise.resolve(jsonResponse({ message: "Not found" }, 404));
      });
      const lines: string[] = [];
      for (const method of ["log", "info", "warn", "error"] as const) {
        vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
          lines.push(args.map(String).join(" "));
        });
      }
      const res = await app.request(
        "/admin/callback?code=abc&state=state-123",
        { headers: { Cookie: "auth_state=state-123; auth_nonce=nonce-123" } },
        env,
      );
      return { res, logs: lines.join("\n") };
    };

    it("signs in with the tokens from Auth0's token response", async () => {
      const { issueToken } = getTestContext();
      const sub = "auth0|callback-user";
      const { res } = await exchangeAnswering({
        access_token: issueToken({ sub }),
        id_token: issueToken({ sub, aud: env.AUTH0_CLIENT_ID, nonce: "nonce-123" }),
        token_type: "Bearer",
        expires_in: 86400,
      });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/admin");
      expect(res.headers.get("set-cookie")).toContain("access_token=");
    });

    it.each([
      ["no id_token", { access_token: "access.token.value" }, "id_token"],
      ["no access_token", { id_token: "id.token.value" }, "access_token"],
      [
        "a token that is not a string",
        { access_token: 7, id_token: "id.token.value" },
        "access_token",
      ],
      ["empty tokens", { access_token: "", id_token: "" }, "id_token"],
      ["a null body", null, "issuePaths"],
      ["a list", [{ access_token: "access.token.value" }], "issuePaths"],
    ])(
      "refuses a token response with %s, logging the field but no token",
      async (_label, body, field) => {
        const { res, logs } = await exchangeAnswering(body);
        expect(res.status).toBe(401);
        const text = await res.text();
        expect(text).toContain("Authentication failed");
        expect(res.headers.get("set-cookie") ?? "").not.toMatch(/(?:access|id)_token=/);
        expect(logs).toContain("Auth0 token response is malformed");
        expect(logs).toContain(field);
        expect(logs).not.toContain("token.value");
      },
    );

    it("answers a token response that is not JSON as our error (500), as before", async () => {
      const { res, logs } = await exchangeAnswering(new Response("<html>id.token.value</html>"));
      expect(res.status).toBe(500);
      expect(await res.text()).toContain("Authentication error");
      expect(logs).toContain("Admin auth callback error");
      expect(logs).toContain("SyntaxError");
      expect(logs).not.toContain("token.value");
    });

    it("does not echo anything from the request", async () => {
      const res = await app.request("/admin/callback?state=<script>x</script>&code=1", {}, env);
      expect(res.status).toBe(400);
      expect(await res.text()).not.toContain("<script>x</script>");
    });

    it("hides the site link when PUBLIC_SITE_URL is unset", async () => {
      const siteless: Env = { ...env, PUBLIC_SITE_URL: undefined };
      const res = await createApp(siteless).request("/admin/callback", {}, siteless);
      expect(res.status).toBe(400);
      const text = await res.text();
      expect(text).toContain("Sign in again");
      expect(text).not.toContain("Return to Toilet Map");
    });
  });

  it("should clear the session if Auth0 revokes the admin permission mid-session", async () => {
    const revokedSub = "auth0|revoked-admin";
    mockGetUserPermissions.mockResolvedValueOnce([]);

    const res = await app.request(
      "/admin",
      { headers: authenticatedHeaders({ sub: revokedSub }) },
      env,
    );

    expect(mockGetUserPermissions).toHaveBeenCalledWith(revokedSub);
    expect(res.status).toBe(403);
    const text = await res.text();
    expect(text).toContain("Admin access required");

    const setCookieHeader = res.headers.get("set-cookie");
    expect(setCookieHeader).toBeTruthy();
    expect(setCookieHeader).toContain("id_token=");
    expect(setCookieHeader?.toLowerCase()).toContain("max-age=0");
  });

  it("should render loos list at /admin/loos when session cookies are present", async () => {
    mockApiResponses();
    const res = await app.request("/admin/loos", { headers: authenticatedHeaders() }, env);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("<title>Toilets - Toilet Map Admin</title>");
    expect(linkTo(text, `${SITE_ORIGIN}/loos/add`)).toContain("Add a toilet");
    expect(text).toContain("Changes are made on the site. You may need to sign in there too.");
    expect(text).not.toContain("/admin/loos/create");
  });

  /** The explorer island's config, from the page's JSON script. */
  const explorerConfig = (html: string) =>
    JSON.parse(
      /<script type="application\/json" id="loos-page-config">([\s\S]*?)<\/script>/.exec(
        html,
      )?.[1] ?? "null",
    );

  it("has no metrics panel in the explorer: the Overview replaces it", async () => {
    const res = await app.request("/admin/loos", { headers: authenticatedHeaders() }, env);
    const text = await res.text();
    const config = explorerConfig(text);
    expect(config.api).toEqual({ search: "/api/loos/search" });
    expect(config).not.toHaveProperty("recentWindowDays");
    expect(text).not.toContain("/api/loos/metrics");
    expect(text).not.toContain("Insights");
  });

  it("passes an area from the URL to the explorer (the Overview's area links)", async () => {
    const res = await app.request(
      "/admin/loos?status=active&area=St%20Albans%20%26%20District",
      { headers: authenticatedHeaders() },
      env,
    );
    const config = explorerConfig(await res.text());
    expect(config.query.area).toBe("St Albans & District");
    expect(config.query.filters.status).toBe("active");
  });

  it("opens the explorer with its defaults when every parameter is junk", async () => {
    const res = await app.request(
      "/admin/loos?page=-3&pageSize=7&sortBy=%3Cscript%3E&sortOrder=sideways" +
        "&status=gone&access=x&payment=%00&verification=maybe",
      { headers: authenticatedHeaders() },
      env,
    );
    expect(res.status).toBe(200);
    expect(explorerConfig(await res.text()).query).toEqual({
      search: "",
      page: 1,
      pageSize: 25,
      sortBy: "updated_at",
      sortOrder: "desc",
      hasCustomSort: false,
      filters: { status: "all", access: "all", payment: "all", verification: "all" },
      area: "",
    });
  });

  it("should render loo detail page from the loo service", async () => {
    const { mockLoo, getById, getReports } = mockLooDetail();

    const res = await app.request(
      `/admin/loos/${mockLoo.id}`,
      { headers: authenticatedHeaders() },
      env,
    );
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain("Loo details");
    expect(text).toContain(mockLoo.name ?? "");
    expect(getById).toHaveBeenCalledWith(mockLoo.id);
    expect(getReports).toHaveBeenCalled();
    // A contributor on the history is plain text: there is no per-person page.
    expect(text).toMatch(/<strong>Testy<\/strong>/);
    expect(text).not.toContain("/admin/users");
  });

  describe("the toilet page reads as GET /api/loos/:id and its reports do", () => {
    const detail = (id: string) =>
      app.request(`/admin/loos/${id}`, { headers: authenticatedHeaders() }, env);

    it("asks for the history with contributor names for a confirmed admin", async () => {
      const { mockLoo, getReports } = mockLooDetail();
      expect((await detail(mockLoo.id)).status).toBe(200);
      expect(getReports).toHaveBeenCalledWith(
        mockLoo.id,
        expect.objectContaining({ includeContributors: true }),
      );
    });

    it("hides contributor names when Auth0 no longer confirms the admin", async () => {
      const { mockLoo, getById, getReports } = mockLooDetail();
      // The admin router has let the request in; Auth0 revokes access:admin before the
      // history is read.
      getById.mockImplementation(() => {
        __adminRoleTestUtils.clearPermissionCache();
        mockGetUserPermissions.mockResolvedValue([]);
        return Promise.resolve(mockLoo);
      });
      // As LooService.getReports does: names only when asked to include them.
      getReports.mockImplementation(async (_id, options) => [
        {
          id: "rep_1",
          contributor: options?.includeContributors ? "Named Contributor" : null,
          createdAt: new Date().toISOString(),
          diff: null,
        },
      ]);

      const res = await detail(mockLoo.id);
      expect(res.status).toBe(200);
      expect(getReports).toHaveBeenCalledWith(
        mockLoo.id,
        expect.objectContaining({ includeContributors: false }),
      );
      const text = await res.text();
      expect(text).toContain("<strong>Hidden (admin only)</strong>");
      expect(text).not.toContain("Named Contributor");
    });

    it("reads the id trimmed and lowercased", async () => {
      const { mockLoo, getById } = mockLooDetail({ name: null });
      const res = await detail(`%20${mockLoo.id.toUpperCase()}`);
      expect(res.status).toBe(200);
      expect(getById).toHaveBeenCalledWith(mockLoo.id);
      expect(await res.text()).toContain("Unnamed Loo");
    });

    it("says a toilet that does not exist is not found, and reads no history", async () => {
      const { getById, getReports } = mockLooDetail();
      getById.mockResolvedValue(null);
      const res = await detail("0".repeat(24));
      expect(res.status).toBe(404);
      const text = await res.text();
      expect(text).toContain("<title>Loo not found - Toilet Map Admin</title>");
      expect(getReports).not.toHaveBeenCalled();
    });

    it("refuses an id that is not one before any query", async () => {
      const { getById } = mockLooDetail();
      const res = await detail("not-a-loo-id");
      expect(res.status).toBe(404);
      const text = await res.text();
      expect(text).toContain("Unable to load loo");
      expect(text).toContain("Invalid loo id: must be a 24 character hexadecimal id");
      expect(getById).not.toHaveBeenCalled();
    });

    // These once reached other API routes through the in-process fetch (a whole dump, a
    // search, the reports JSON read as a toilet). Now none is an id, so nothing is queried.
    it.each([
      "search",
      "dump",
      "1e1a6eb93a725687459ff4cf%2Freports",
      "1e1a6eb93a725687459ff4cf%3Fx=1",
    ])("treats %s as an invalid id, without a service call", async (id) => {
      const { getById, getReports } = mockLooDetail();
      const searchSpy = vi.spyOn(LooService.prototype, "search");
      const res = await detail(id);
      expect(await res.text()).toContain("Invalid loo id");
      expect(getById).not.toHaveBeenCalled();
      expect(getReports).not.toHaveBeenCalled();
      expect(searchSpy).not.toHaveBeenCalled();
    });

    it.each([
      ["the toilet", "getById"],
      ["its history", "getReports"],
    ] as const)(
      "shows an error page, and logs no database error text, when %s cannot be read",
      async (_label, method) => {
        const mocks = mockLooDetail();
        // A database error's message can quote query arguments.
        const failure = Object.assign(new Error("connection detail with a query argument"), {
          name: "PrismaClientKnownRequestError",
          code: "P1001",
        });
        mocks[method].mockRejectedValue(failure);
        const logged: string[] = [];
        vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
          logged.push(
            args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "),
          );
        });
        const res = await detail(mocks.mockLoo.id);
        expect(res.status).toBe(500);
        const text = await res.text();
        expect(text).toContain("<title>Error loading loo - Toilet Map Admin</title>");
        expect(text).toContain("We could not retrieve the loo details.");
        expect(text).not.toContain("connection detail");

        const entry = logged.join("\n");
        expect(entry).toContain("Failed to load loo detail data in admin page");
        expect(entry).toContain("PrismaClientKnownRequestError");
        expect(entry).toContain("P1001");
        expect(entry).not.toContain("connection detail");
      },
    );
  });

  describe("changes happen on the public site", () => {
    it("links an active toilet to the site's edit, open and remove pages, in a new tab", async () => {
      const { mockLoo } = mockLooDetail({ active: true });
      const res = await app.request(
        `/admin/loos/${mockLoo.id}`,
        { headers: authenticatedHeaders() },
        env,
      );
      expect(res.status).toBe(200);
      const text = await res.text();
      const site = `${SITE_ORIGIN}/loos/${mockLoo.id}`;

      const edit = linkTo(text, `${site}/edit`);
      expect(edit).toContain("Edit on the site");
      expect(edit).toContain('target="_blank"');
      expect(edit).toContain('rel="noopener"');
      expect(linkTo(text, site)).toContain("Open on the site");
      expect(linkTo(text, `${site}/remove`)).toContain("Remove on the site");
      expect(text).not.toContain("Restore on the site");
      expect(text).not.toContain("no active status");
      expect(text).toContain("Changes are made on the site. You may need to sign in there too.");
      // The admin keeps no form of its own.
      expect(text).not.toContain(`/admin/loos/${mockLoo.id}/edit`);
    });

    it("offers a removed toilet's restore on the site instead of Remove", async () => {
      const { mockLoo } = mockLooDetail({ active: false });
      const res = await app.request(
        `/admin/loos/${mockLoo.id}`,
        { headers: authenticatedHeaders() },
        env,
      );
      const text = await res.text();
      const site = `${SITE_ORIGIN}/loos/${mockLoo.id}`;

      expect(linkTo(text, `${site}?restore=1`)).toContain("Restore on the site");
      expect(linkTo(text, `${site}/edit`)).toContain("Edit on the site");
      expect(text).not.toContain(`${site}/remove`);
    });

    it("offers neither remove nor restore when active is NULL, and says why", async () => {
      const { mockLoo } = mockLooDetail({ active: null });
      const res = await app.request(
        `/admin/loos/${mockLoo.id}`,
        { headers: authenticatedHeaders() },
        env,
      );
      const text = await res.text();
      const site = `${SITE_ORIGIN}/loos/${mockLoo.id}`;

      expect(linkTo(text, `${site}/edit`)).toContain("Edit on the site");
      expect(text).not.toContain(`${site}/remove`);
      expect(text).not.toContain(`${site}?restore=1`);
      expect(text).toContain(
        "This toilet has no active status, so the site cannot remove or restore it.",
      );
    });

    it("hides the site links when PUBLIC_SITE_URL is unset or invalid", async () => {
      mockApiResponses();
      for (const PUBLIC_SITE_URL of [undefined, "not a url"]) {
        const siteless: Env = { ...env, PUBLIC_SITE_URL };
        const sitelessApp = createApp(siteless);
        const { mockLoo } = mockLooDetail();

        const detail = await sitelessApp.request(
          `/admin/loos/${mockLoo.id}`,
          { headers: authenticatedHeaders(undefined, siteless) },
          siteless,
        );
        expect(detail.status).toBe(200);
        const detailHtml = await detail.text();
        expect(detailHtml).toContain(mockLoo.name ?? "");
        for (const label of [
          "Edit on the site",
          "Open on the site",
          "Restore on the site",
          "Changes are made on the site",
        ]) {
          expect(detailHtml).not.toContain(label);
        }
        expect(detailHtml).not.toContain(`/loos/${mockLoo.id}/remove`);

        const list = await sitelessApp.request(
          "/admin/loos",
          { headers: authenticatedHeaders(undefined, siteless) },
          siteless,
        );
        expect(list.status).toBe(200);
        expect(await list.text()).not.toContain("Add a toilet");
      }
    });

    it.each([
      ["/admin/loos/create", "/loos/add"],
      ["/admin/loos/1e1a6eb93a725687459ff4cf/edit", "/loos/1e1a6eb93a725687459ff4cf/edit"],
    ])("redirects the old admin form %s to the site's %s", async (path, sitePath) => {
      const res = await app.request(path, { headers: authenticatedHeaders() }, env);
      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toBe(`${SITE_ORIGIN}${sitePath}`);
    });

    it("redirects the old admin forms to the toilet list when PUBLIC_SITE_URL is unset", async () => {
      const siteless: Env = { ...env, PUBLIC_SITE_URL: undefined };
      const sitelessApp = createApp(siteless);
      for (const path of ["/admin/loos/create", "/admin/loos/1e1a6eb93a725687459ff4cf/edit"]) {
        const res = await sitelessApp.request(
          path,
          { headers: authenticatedHeaders(undefined, siteless) },
          siteless,
        );
        expect(res.status).toBe(302);
        expect(res.headers.get("Location")).toBe("/admin/loos");
      }
    });

    it("still needs an admin session for the old form URLs", async () => {
      const res = await app.request("/admin/loos/create", {}, env);
      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toContain("/admin/login");
    });
  });

  describe("signing out", () => {
    it("clears the session cookies and redirects to /admin/signed-out", async () => {
      const res = await app.request("/admin/logout", { headers: authenticatedHeaders() }, env);
      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toBe("/admin/signed-out");
      const cleared = res.headers.getSetCookie();
      for (const name of ["access_token", "id_token"]) {
        expect(cleared.find((cookie) => cookie.startsWith(`${name}=;`))).toMatch(/Max-Age=0/);
      }
    });

    it("lands on a page that needs no session, with links to sign in and to the site", async () => {
      const res = await app.request("/admin/signed-out", {}, env);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("x-robots-tag")).toBe("noindex");
      expect(res.headers.get("cache-control")).toBe("no-store");
      const text = await res.text();
      expect(text).toContain("<title>Signed out - Toilet Map Admin</title>");
      expect(text).toContain("You have signed out of the admin");
      expect(linkTo(text, "/admin/login")).toContain("Sign in again");
      expect(linkTo(text, `${SITE_ORIGIN}/`)).toContain("Return to Toilet Map");
      // No admin links: the visitor is signed out.
      expect(text).not.toContain('<nav aria-label="Admin">');
    });

    it("leaves out the site link when PUBLIC_SITE_URL is unset", async () => {
      const res = await app.request("/admin/signed-out", {}, { ...env, PUBLIC_SITE_URL: "" });
      const text = await res.text();
      expect(linkTo(text, "/admin/login")).toContain("Sign in again");
      expect(text).not.toContain("Return to Toilet Map");
    });

    it("just shows the page to a visitor still signed in, signing no one out", async () => {
      const res = await app.request("/admin/signed-out", { headers: authenticatedHeaders() }, env);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("You have signed out of the admin");
      expect(res.headers.getSetCookie()).toEqual([]);
      // It asks Auth0 nothing.
      expect(mockGetUserPermissions).not.toHaveBeenCalled();
    });
  });

  it.each(["/admin/users", "/admin/users/statistics", "/admin/users/statistics?handle=Testy"])(
    "sends the old user statistics page %s to the Overview (301)",
    async (path) => {
      const res = await app.request(path, { headers: authenticatedHeaders() }, env);
      expect(res.status).toBe(301);
      expect(res.headers.get("Location")).toBe("/admin");
    },
  );

  it.each([
    ["GET", "/admin/users/admin"],
    ["POST", "/admin/users/admin/permissions"],
  ])("no longer serves user administration: %s %s is a 404", async (method, path) => {
    const res = await app.request(
      path,
      {
        method,
        headers: {
          ...authenticatedHeaders(),
          "content-type": "application/x-www-form-urlencoded",
        },
        body:
          method === "POST"
            ? new URLSearchParams({
                user_id: "auth0|user123",
                permission: ADMIN_PERMISSION,
                intent: "grant",
              }).toString()
            : undefined,
      },
      env,
    );
    expect(res.status).toBe(404);
    // The admin itself was confirmed: the 404 is the route, not the gate.
    expect(mockGetUserPermissions).toHaveBeenCalled();
    expect(await res.text()).toContain("<title>Page not found - Toilet Map Admin</title>");
  });

  describe("pages for a path that names nothing, and for an error", () => {
    it.each(["/admin/no-such-page", "/admin/loos/1e1a6eb93a725687459ff4cf/no-such-tab"])(
      "answers %s with the admin's not-found page (404)",
      async (path) => {
        const res = await app.request(path, { headers: authenticatedHeaders() }, env);
        expect(res.status).toBe(404);
        expect(res.headers.get("content-type")).toContain("text/html");
        expect(res.headers.get("cache-control")).toBe("no-store");
        const text = await res.text();
        expect(text).toContain("<title>Page not found - Toilet Map Admin</title>");
        expect(text).toContain("There is no admin page at this address.");
        expect(text).toContain('href="/admin"');
      },
    );

    it("still sends a signed-out visitor at an unknown path to sign in", async () => {
      const res = await app.request("/admin/no-such-page", {}, env);
      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toBe("/admin/login");
    });

    it("still answers a signed-in non-admin at an unknown path with the access page", async () => {
      const res = await app.request(
        "/admin/no-such-page",
        { headers: authenticatedHeaders({ permissions: [] }) },
        env,
      );
      expect(res.status).toBe(403);
      expect(await res.text()).toContain("Admin access required");
    });

    it("answers an unhandled error with the admin's error page (500), logging no message text", async () => {
      vi.spyOn(prismaModule, "createPrismaClient").mockReturnValue(stubPrismaClient);
      vi.spyOn(FeedbackService.prototype, "list").mockRejectedValue(
        Object.assign(new Error("connection detail with a query argument"), {
          name: "PrismaClientKnownRequestError",
          code: "P1001",
        }),
      );
      const logged: string[] = [];
      vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
        logged.push(
          args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "),
        );
      });

      const res = await app.request("/admin/feedback", { headers: authenticatedHeaders() }, env);
      expect(res.status).toBe(500);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(res.headers.get("cache-control")).toBe("no-store");
      const text = await res.text();
      expect(text).toContain("<title>Something went wrong - Toilet Map Admin</title>");
      expect(text).toContain("The admin could not finish this request.");
      expect(text).not.toContain("connection detail");
      // No admin links: the error may come before the visitor is confirmed as an admin.
      expect(text).not.toContain('<nav aria-label="Admin">');

      const entry = logged.join("\n");
      expect(entry).toContain("Unhandled error");
      expect(entry).toContain("P1001");
      expect(entry).not.toContain("connection detail");
    });
  });

  describe("fails closed when Auth0 cannot confirm admin access", () => {
    /**
     * Denied, but with a page that says Auth0 could not be asked (never "Admin
     * access required", which reads as "you are not an admin"), and the
     * session kept: a missing secret or an outage is no reason to sign out.
     */
    const expectDeniedKeepingSession = async (res: Response) => {
      expect(res.status).toBe(403);
      const text = await res.text();
      expect(text).toContain("Admin access could not be checked");
      expect(text).toContain("This does not mean your account has lost admin access.");
      expect(text).toContain('href="/admin/logout"');
      expect(text).not.toContain("Admin access required");
      expect(res.headers.get("set-cookie") ?? "").not.toContain("access_token=;");
      return text;
    };

    const envWithoutManagement = (ENVIRONMENT: Env["ENVIRONMENT"]): Env => ({
      ...env,
      ENVIRONMENT,
      AUTH0_MANAGEMENT_CLIENT_ID: "",
      AUTH0_MANAGEMENT_CLIENT_SECRET: "",
    });

    it("denies admin access outside development when Management credentials are missing", async () => {
      for (const ENVIRONMENT of ["preview", "production", undefined] as const) {
        const envWithoutMgmt = envWithoutManagement(ENVIRONMENT);
        const res = await createApp(envWithoutMgmt).request(
          "/admin/loos?page=2",
          { headers: authenticatedHeaders(undefined, envWithoutMgmt) },
          envWithoutMgmt,
        );
        const text = await expectDeniedKeepingSession(res);
        // Try again keeps the query, so filters and the page survive.
        expect(text).toContain('href="/admin/loos?page=2"');
        if (ENVIRONMENT === "preview") {
          expect(text).toContain("This is a preview deployment");
          expect(text).toContain("<code>PREVIEW_AUTH0_MANAGEMENT_CLIENT_SECRET</code>");
        } else {
          expect(text).not.toContain("This is a preview deployment");
          expect(text).toContain("<code>AUTH0_MANAGEMENT_CLIENT_SECRET</code>");
        }
      }
    });

    it("sends a refused form post's Try again link back to the dashboard", async () => {
      const envWithoutMgmt = envWithoutManagement("preview");
      const res = await createApp(envWithoutMgmt).request(
        "/admin/dataset/regenerate",
        {
          method: "POST",
          headers: {
            ...authenticatedHeaders(undefined, envWithoutMgmt),
            "content-type": "application/x-www-form-urlencoded",
          },
          body: "",
        },
        envWithoutMgmt,
      );
      const text = await expectDeniedKeepingSession(res);
      expect(text).toContain('href="/admin"');
    });

    it("denies admin access when the permission lookup fails and there is no recent answer", async () => {
      mockGetUserPermissions.mockRejectedValue(new Error("Auth0 Management API unavailable"));
      const res = await app.request("/admin", { headers: authenticatedHeaders() }, env);
      const text = await expectDeniedKeepingSession(res);
      expect(text).toContain("Auth0 did not answer");
      expect(text).toContain("try again in a few minutes");
      expect(text).not.toContain("PREVIEW_AUTH0_MANAGEMENT");
    });

    it("treats a Management client that cannot be set up as a settings problem, not an outage", async () => {
      vi.mocked(Auth0ManagementClient.fromEnv).mockImplementation(() => {
        throw new Error("Invalid URL");
      });
      const res = await app.request("/admin", { headers: authenticatedHeaders() }, env);
      const text = await expectDeniedKeepingSession(res);
      expect(text).toContain("missing or could not be used");
      expect(text).not.toContain("Auth0 did not answer");
    });

    it("still says Admin access required to a user whose token has no admin permission", async () => {
      // Missing credentials change nothing for a token that never claimed access:admin.
      const envWithoutMgmt = envWithoutManagement("preview");
      const res = await createApp(envWithoutMgmt).request(
        "/admin",
        { headers: authenticatedHeaders({ permissions: [] }, envWithoutMgmt) },
        envWithoutMgmt,
      );
      expect(res.status).toBe(403);
      const text = await res.text();
      expect(text).toContain("Admin access required");
      expect(text).not.toContain("could not be checked");
      expect(res.headers.get("set-cookie")?.toLowerCase()).toContain("max-age=0");
    });

    it("keeps using the last good answers for a short while when later lookups fail", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const first = await app.request("/admin", { headers: authenticatedHeaders() }, env);
        expect(first.status).toBe(200);

        // Past the 60 s cache, inside the 5 min grace period. In an outage both
        // the permission and the block lookups fail.
        vi.setSystemTime(Date.now() + 2 * 60 * 1000);
        mockGetUserPermissions.mockRejectedValue(new Error("Auth0 Management API unavailable"));
        mockIsUserBlocked.mockRejectedValue(new Error("Auth0 Management API unavailable"));
        const second = await app.request("/admin", { headers: authenticatedHeaders() }, env);
        expect(second.status).toBe(200);

        expect(mockIsUserBlocked).toHaveBeenCalledTimes(2);

        // Past the grace period: denied, but the session is kept.
        vi.setSystemTime(Date.now() + 10 * 60 * 1000);
        const third = await app.request("/admin", { headers: authenticatedHeaders() }, env);
        await expectDeniedKeepingSession(third);
      } finally {
        vi.useRealTimers();
      }
    });

    it("denies a blocked admin and clears their session", async () => {
      mockIsUserBlocked.mockResolvedValue(true);
      const res = await app.request(
        "/admin/pending/some-change/approve",
        {
          method: "POST",
          headers: {
            ...authenticatedHeaders({ sub: "auth0|blocked-admin" }),
            "content-type": "application/x-www-form-urlencoded",
          },
          body: "",
        },
        env,
      );
      expect(mockIsUserBlocked).toHaveBeenCalledWith("auth0|blocked-admin");
      expect(res.status).toBe(403);
      const text = await res.text();
      expect(text).toContain("Admin access required");
      expect(text).not.toContain("could not be checked");
      expect(res.headers.get("set-cookie")?.toLowerCase()).toContain("max-age=0");
    });

    it("denies an admin whose block status cannot be confirmed", async () => {
      mockIsUserBlocked.mockRejectedValue(new Error("Auth0 Management API unavailable"));
      const res = await app.request("/admin", { headers: authenticatedHeaders() }, env);
      await expectDeniedKeepingSession(res);
    });
  });

  describe("requireAdminRole's JSON answer (no custom handler)", () => {
    const adminUser: RequestUser = { sub: "auth0|json-admin", permissions: [ADMIN_PERMISSION] };

    const requestAs = (user: RequestUser, activeEnv: Env) => {
      const api = new Hono<{ Bindings: Env; Variables: AppVariables }>();
      api.use("*", async (c, next) => {
        c.set("user", user);
        await next();
      });
      api.get("/check", requireAdminRole(), (c) => c.json({ ok: true }));
      return api.request("/check", {}, activeEnv);
    };

    it("lets a confirmed admin through", async () => {
      const res = await requestAs(adminUser, env);
      expect(res.status).toBe(200);
    });

    it("says Admin role required when Auth0 confirms the user is not an admin", async () => {
      mockGetUserPermissions.mockResolvedValue([]);
      const res = await requestAs(adminUser, env);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ message: "Forbidden: Admin role required" });
    });

    it("says admin access could not be confirmed when Auth0 cannot be asked", async () => {
      const envWithoutMgmt: Env = {
        ...env,
        ENVIRONMENT: "preview",
        AUTH0_MANAGEMENT_CLIENT_ID: "",
        AUTH0_MANAGEMENT_CLIENT_SECRET: "",
      };
      const res = await requestAs(adminUser, envWithoutMgmt);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        message: "Forbidden: Admin access could not be confirmed",
      });
    });

    it("says admin access could not be confirmed when Auth0 does not answer", async () => {
      mockGetUserPermissions.mockRejectedValue(new Error("Auth0 Management API unavailable"));
      const res = await requestAs(adminUser, env);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({
        message: "Forbidden: Admin access could not be confirmed",
      });
    });
  });

  describe("CSRF: cookie-authenticated admin POSTs must be same-origin", () => {
    const post = (path: string, headers: Record<string, string>, body = "") =>
      app.request(
        path,
        {
          method: "POST",
          headers: {
            Cookie: buildSessionCookie(),
            "content-type": "application/x-www-form-urlencoded",
            ...headers,
          },
          body,
        },
        env,
      );

    const PATHS = [
      "/admin/pending/some-change/approve",
      "/admin/pending/some-change/reject",
      "/admin/dataset/regenerate",
      "/admin/feedback/some-feedback/delete",
    ];

    /** A feedback delete that never reaches the database: the id is not a number. */
    const FEEDBACK_DELETE = "/admin/feedback/some-feedback/delete";
    const CONFIRMED = new URLSearchParams({ confirm: "delete" }).toString();

    it.each(PATHS)("refuses a cross-site POST to %s with a 403 page", async (path) => {
      const res = await post(path, { Origin: "https://evil.example" });
      expect(res.status).toBe(403);
      expect(res.headers.get("content-type")).toContain("text/html");
      expect(await res.text()).toContain("Request blocked");
      // Refused before authentication: the Management API was never asked.
      expect(mockGetUserPermissions).not.toHaveBeenCalled();
    });

    it.each([
      ["a same-site subdomain", { Origin: "http://api.localhost" }],
      ["a null Origin", { Origin: "null" }],
      ["a cross-site Sec-Fetch-Site without Origin", { "Sec-Fetch-Site": "cross-site" }],
      ["a same-site Sec-Fetch-Site without Origin", { "Sec-Fetch-Site": "same-site" }],
      ["neither Origin nor Sec-Fetch-Site", {}],
    ])("refuses %s", async (_label, headers) => {
      const res = await post(FEEDBACK_DELETE, headers, CONFIRMED);
      expect(res.status).toBe(403);
      expect(mockGetUserPermissions).not.toHaveBeenCalled();
    });

    it.each([
      ["a same-origin Origin", { Origin: ADMIN_ORIGIN }],
      ["Sec-Fetch-Site: same-origin without Origin", { "Sec-Fetch-Site": "same-origin" }],
    ])("accepts %s", async (_label, headers) => {
      const res = await post(FEEDBACK_DELETE, headers, CONFIRMED);
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/admin/feedback?notice=not-found");
      expect(mockGetUserPermissions).toHaveBeenCalled();
    });
  });

  it("sends no CORS headers on /admin, even to an allowed origin", async () => {
    const allowed = "https://www.toiletmap.org.uk";
    const corsEnv: Env = { ...env, ALLOWED_ORIGINS: allowed };
    const corsApp = createApp(corsEnv);
    const inits: RequestInit[] = [
      { headers: { ...authenticatedHeaders(), Origin: allowed } },
      {
        method: "OPTIONS",
        headers: { Origin: allowed, "Access-Control-Request-Method": "POST" },
      },
    ];
    for (const init of inits) {
      const res = await corsApp.request("/admin", init, corsEnv);
      for (const [name] of res.headers) {
        expect(name.toLowerCase().startsWith("access-control-")).toBe(false);
      }
    }
  });
});
