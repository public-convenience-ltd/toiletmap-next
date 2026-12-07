// @vitest-environment node
// Tests for the CMS's GitHub sign-in endpoints (/api/cms-oauth/*). The leading underscore
// keeps Astro from treating this file as a route.

import { env } from "cloudflare:workers";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CMS_OAUTH_STATE_COOKIE, resetCmsOAuthLogRepeats } from "../../../server/cmsOAuth";
import { isAllowedApiPath } from "../../../server/proxy";
import { GET as auth } from "./auth";
import { GET as callback } from "./callback";
import { GET as status } from "./status";

const ORIGIN = "https://site.example";

type CookieOpts = Record<string, unknown>;

const makeCookies = (initial: Record<string, string> = {}) => {
  const jar = new Map(Object.entries(initial));
  const set = vi.fn((name: string, value: string, _opts?: CookieOpts) => {
    jar.set(name, value);
  });
  const del = vi.fn((name: string, _opts?: CookieOpts) => {
    jar.delete(name);
  });
  return {
    jar,
    set,
    delete: del,
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) as string } : undefined),
  };
};

const CLIENT_IP = "203.0.113.7";

const call = async (handler: typeof auth, ctx: Record<string, unknown>) => {
  const url = (ctx.url as URL | undefined) ?? new URL("/api/cms-oauth/status", ORIGIN);
  const request = new Request(url, { headers: { "cf-connecting-ip": CLIENT_IP } });
  // biome-ignore lint/suspicious/noExplicitAny: a minimal stand-in for Astro's APIContext
  return (await handler({ url, request, ...ctx } as any)) as Response;
};

const configure = () =>
  Object.assign(env, {
    GITHUB_OAUTH_CLIENT_ID: "client-id",
    GITHUB_OAUTH_CLIENT_SECRET: "client-secret",
  });

/** The hand-off script's message to the CMS window, from a result page. */
const handoffMessage = (html: string) => html.match(/var message = ("(?:[^"\\]|\\.)*");/)?.[1];

beforeEach(() => {
  Object.assign(env, {
    GITHUB_OAUTH_CLIENT_ID: undefined,
    GITHUB_OAUTH_CLIENT_SECRET: undefined,
    CMS_OAUTH_RATE_LIMIT: undefined,
  });
  resetCmsOAuthLogRepeats();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Every line logged with console.warn during `run`. */
const warnings = async (run: () => Promise<unknown>) => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  await run();
  return warn.mock.calls.map((args) => args.join(" "));
};

describe("routing", () => {
  it("are static, server-rendered routes the API proxy never handles", () => {
    for (const name of ["auth", "callback", "status"]) {
      const source = readFileSync(new URL(`./${name}.ts`, import.meta.url), "utf8");
      expect(source, name).toContain("export const prerender = false;");
      expect(source, name).toContain("export const GET");
    }
    // Static routes outrank src/pages/api/[...path].ts; and were one ever proxied, the
    // proxy's allow-list would refuse it rather than forward it to the API.
    for (const path of [
      "/api/cms-oauth/auth",
      "/api/cms-oauth/callback",
      "/api/cms-oauth/status",
    ]) {
      expect(isAllowedApiPath(path), path).toBe(false);
    }
  });
});

describe("without GITHUB_OAUTH_CLIENT_ID / GITHUB_OAUTH_CLIENT_SECRET", () => {
  it.each([
    ["auth", auth, "/api/cms-oauth/auth?provider=github&scope=public_repo"],
    ["callback", callback, "/api/cms-oauth/callback?code=c&state=s"],
  ])('%s answers 503 "CMS sign-in isn\'t configured yet"', async (_, handler, path) => {
    const cookies = makeCookies({ [CMS_OAUTH_STATE_COOKIE]: "s" });
    const res = await call(handler, { url: new URL(path, ORIGIN), cookies });
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const html = await res.text();
    expect(html).toContain("CMS sign-in isn&#39;t configured yet");
    expect(handoffMessage(html)).toContain("NOT_CONFIGURED");
    expect(cookies.set).not.toHaveBeenCalled();
  });

  it("is half-configured with only one of the two: still 503", async () => {
    Object.assign(env, { GITHUB_OAUTH_CLIENT_ID: "client-id" });
    const res = await call(auth, {
      url: new URL("/api/cms-oauth/auth", ORIGIN),
      cookies: makeCookies(),
    });
    expect(res.status).toBe(503);
  });

  it("status says so", async () => {
    const res = await call(status, {});
    expect(res.headers.get("cache-control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({ configured: false });
    configure();
    await expect((await call(status, {})).json()).resolves.toEqual({ configured: true });
  });
});

describe("GET /api/cms-oauth/auth", () => {
  beforeEach(configure);

  it("stores a random state in a short-lived httpOnly cookie and redirects to GitHub", async () => {
    const cookies = makeCookies();
    const res = await call(auth, {
      url: new URL(
        "/api/cms-oauth/auth?provider=github&site_id=site.example&scope=public_repo,user",
        ORIGIN,
      ),
      cookies,
    });
    expect(res.status).toBe(302);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const location = new URL(res.headers.get("location") ?? "");
    expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(location.searchParams.get("client_id")).toBe("client-id");
    expect(location.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/cms-oauth/callback`);
    expect(location.searchParams.get("scope")).toBe("public_repo");

    const state = cookies.jar.get(CMS_OAUTH_STATE_COOKIE);
    expect(state).toMatch(/^[0-9a-f]{64}$/);
    expect(location.searchParams.get("state")).toBe(state);
    const opts = cookies.set.mock.calls[0][2];
    expect(opts).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/api/cms-oauth",
    });
    expect(opts?.maxAge).toBeLessThanOrEqual(600);
    // The secret never goes to the browser.
    expect(res.headers.get("location")).not.toContain("client-secret");
  });

  it("uses a new state every time", async () => {
    const a = makeCookies();
    const b = makeCookies();
    await call(auth, { url: new URL("/api/cms-oauth/auth", ORIGIN), cookies: a });
    await call(auth, { url: new URL("/api/cms-oauth/auth", ORIGIN), cookies: b });
    expect(a.jar.get(CMS_OAUTH_STATE_COOKIE)).not.toBe(b.jar.get(CMS_OAUTH_STATE_COOKIE));
  });

  it.each([
    "public_repo,user", // what Sveltia asks for
    "repo",
    "repo,admin:org,workflow",
    "",
  ])("only ever asks GitHub for public_repo (scope=%s)", async (scope) => {
    const res = await call(auth, {
      url: new URL(`/api/cms-oauth/auth?provider=github&scope=${scope}`, ORIGIN),
      cookies: makeCookies(),
    });
    expect(new URL(res.headers.get("location") ?? "").searchParams.get("scope")).toBe(
      "public_repo",
    );
  });

  it("refuses providers other than GitHub", async () => {
    const cookies = makeCookies();
    const res = await call(auth, {
      url: new URL("/api/cms-oauth/auth?provider=gitlab", ORIGIN),
      cookies,
    });
    expect(res.status).toBe(400);
    expect(cookies.set).not.toHaveBeenCalled();
  });
});

describe("GET /api/cms-oauth/callback", () => {
  beforeEach(configure);

  const githubReturnsToken = () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ access_token: "gho_token", token_type: "bearer" }),
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  };

  it("swaps the code for a token and hands it to the CMS window at our own origin", async () => {
    const fetchMock = githubReturnsToken();
    const cookies = makeCookies({ [CMS_OAUTH_STATE_COOKIE]: "state-1" });
    const res = await call(callback, {
      url: new URL("/api/cms-oauth/callback?code=code-1&state=state-1", ORIGIN),
      cookies,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://github.com/login/oauth/access_token");
    expect(JSON.parse(String(init.body))).toMatchObject({
      client_id: "client-id",
      client_secret: "client-secret",
      code: "code-1",
      redirect_uri: `${ORIGIN}/api/cms-oauth/callback`,
    });

    const html = await res.text();
    expect(JSON.parse(handoffMessage(html) ?? '""')).toBe(
      'authorization:github:success:{"provider":"github","token":"gho_token"}',
    );
    // postMessage only ever targets our origin; the legacy endpoint used "*".
    expect(html).toContain(`var origin = "${ORIGIN}";`);
    expect(html).toContain("opener.postMessage(message, origin)");
    expect(html).toContain("opener.postMessage(handshake, origin)");
    expect(html).not.toMatch(/postMessage\([^)]*["']\*["']/);
    expect(html).not.toContain("client-secret");
    // The state is single-use.
    expect(cookies.jar.has(CMS_OAUTH_STATE_COOKIE)).toBe(false);
    expect(cookies.delete).toHaveBeenCalledWith(CMS_OAUTH_STATE_COOKIE, { path: "/api/cms-oauth" });
  });

  it.each([
    ["a different state", { [CMS_OAUTH_STATE_COOKIE]: "state-1" }, "?code=c&state=state-2"],
    ["no state cookie", {}, "?code=c&state=state-1"],
    ["no state parameter", { [CMS_OAUTH_STATE_COOKIE]: "state-1" }, "?code=c"],
  ])("rejects %s with 400, without calling GitHub", async (_, jar, query) => {
    const fetchMock = githubReturnsToken();
    const cookies = makeCookies(jar);
    const res = await call(callback, {
      url: new URL(`/api/cms-oauth/callback${query}`, ORIGIN),
      cookies,
    });
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    const html = await res.text();
    expect(handoffMessage(html)).toContain("CSRF_DETECTED");
    expect(html).not.toContain("gho_token");
    expect(cookies.jar.has(CMS_OAUTH_STATE_COOKIE)).toBe(false);
  });

  it("reports a refused or cancelled GitHub sign-in", async () => {
    const fetchMock = githubReturnsToken();
    const res = await call(callback, {
      url: new URL("/api/cms-oauth/callback?error=access_denied&state=state-1", ORIGIN),
      cookies: makeCookies({ [CMS_OAUTH_STATE_COOKIE]: "state-1" }),
    });
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(handoffMessage(await res.text())).toContain("AUTH_DENIED");
  });

  it("needs a code", async () => {
    const res = await call(callback, {
      url: new URL("/api/cms-oauth/callback?state=state-1", ORIGIN),
      cookies: makeCookies({ [CMS_OAUTH_STATE_COOKIE]: "state-1" }),
    });
    expect(res.status).toBe(400);
  });

  it("answers 502 when GitHub won't swap the code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ error: "bad_verification_code" })),
    );
    const res = await call(callback, {
      url: new URL("/api/cms-oauth/callback?code=old&state=state-1", ORIGIN),
      cookies: makeCookies({ [CMS_OAUTH_STATE_COOKIE]: "state-1" }),
    });
    expect(res.status).toBe(502);
    const message = handoffMessage(await res.text()) ?? "";
    expect(message).toContain("authorization:github:error:");
    expect(message).not.toContain('token\\":');
  });
});

const githubAnswers = (response: Response) => {
  const fetchMock = vi.fn(async () => response.clone());
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

describe("per-IP rate limit (CMS_OAUTH_RATE_LIMIT)", () => {
  beforeEach(configure);

  const limiter = (success: boolean) => {
    const limit = vi.fn(async (_: { key: string }) => ({ success }));
    Object.assign(env, { CMS_OAUTH_RATE_LIMIT: { limit } });
    return limit;
  };

  it("counts every endpoint against one key per IP", async () => {
    const limit = limiter(true);
    githubAnswers(Response.json({ access_token: "gho_token" }));
    await call(status, {});
    await call(auth, { url: new URL("/api/cms-oauth/auth", ORIGIN), cookies: makeCookies() });
    await call(callback, {
      url: new URL("/api/cms-oauth/callback?code=c&state=s", ORIGIN),
      cookies: makeCookies({ [CMS_OAUTH_STATE_COOKIE]: "s" }),
    });
    expect(limit.mock.calls.map(([options]) => options.key)).toEqual([
      `cms-oauth:${CLIENT_IP}`,
      `cms-oauth:${CLIENT_IP}`,
      `cms-oauth:${CLIENT_IP}`,
    ]);
  });

  it("counts an IPv6 visitor by their /64, so a routed /64 is one bucket", async () => {
    const limit = limiter(true);
    for (const ip of ["2001:db8:1:2::1", "2001:db8:1:2:aaaa:bbbb:cccc:dddd", "2001:db8:1:3::1"]) {
      const url = new URL("/api/cms-oauth/status", ORIGIN);
      const request = new Request(url, { headers: { "cf-connecting-ip": ip } });
      await call(status, { request });
    }
    expect(limit.mock.calls.map(([options]) => options.key)).toEqual([
      "cms-oauth:2001:db8:1:2::/64",
      "cms-oauth:2001:db8:1:2::/64",
      "cms-oauth:2001:db8:1:3::/64",
    ]);
  });

  it("answers the sign-in popup 429 with a message for the CMS, and starts nothing", async () => {
    limiter(false);
    const fetchMock = githubAnswers(Response.json({ access_token: "gho_token" }));
    const cookies = makeCookies({ [CMS_OAUTH_STATE_COOKIE]: "s" });
    let res = new Response();
    const logs = await warnings(async () => {
      res = await call(auth, { url: new URL("/api/cms-oauth/auth", ORIGIN), cookies });
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(res.headers.get("location")).toBeNull();
    expect(handoffMessage(await res.text())).toContain("RATE_LIMITED");
    expect(cookies.set).not.toHaveBeenCalled();

    const cb = await call(callback, {
      url: new URL("/api/cms-oauth/callback?code=c&state=s", ORIGIN),
      cookies,
    });
    expect(cb.status).toBe(429);
    expect(handoffMessage(await cb.text())).toContain("RATE_LIMITED");
    expect(fetchMock).not.toHaveBeenCalled();

    expect(logs).toEqual(["[cms-oauth] auth failed: RATE_LIMITED"]);
  });

  it("answers the status check 429 (cms-loader.js then loads the editor anyway)", async () => {
    limiter(false);
    const res = await call(status, {});
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("fails open when the limiter errors, and says so", async () => {
    Object.assign(env, {
      CMS_OAUTH_RATE_LIMIT: {
        limit: vi.fn(() => Promise.reject(new Error("down"))),
      },
    });
    let res = new Response();
    const logs = await warnings(async () => {
      res = await call(auth, {
        url: new URL("/api/cms-oauth/auth", ORIGIN),
        cookies: makeCookies(),
      });
    });
    expect(res.status).toBe(302);
    expect(logs).toEqual([
      "[cms-oauth] auth: the rate limiter failed, so the request went through",
    ]);
  });
});

describe("failure logs", () => {
  beforeEach(() => {
    configure();
    // A limiter that lets everything through, so no "no binding" line joins the logs.
    Object.assign(env, { CMS_OAUTH_RATE_LIMIT: { limit: async () => ({ success: true }) } });
  });

  const SECRET_CODE = "code-that-must-not-be-logged";
  const SECRET_STATE = "state-that-must-not-be-logged";

  const callbackWith = (query: string, jar: Record<string, string>) =>
    call(callback, {
      url: new URL(`/api/cms-oauth/callback${query}`, ORIGIN),
      cookies: makeCookies(jar),
    });

  it.each([
    [
      "a forged or stale state",
      `?code=${SECRET_CODE}&state=other`,
      { [CMS_OAUTH_STATE_COOKIE]: SECRET_STATE },
      "[cms-oauth] callback failed: CSRF_DETECTED (state mismatch)",
    ],
    [
      "an expired state cookie",
      `?code=${SECRET_CODE}&state=${SECRET_STATE}`,
      {},
      "[cms-oauth] callback failed: CSRF_DETECTED (no state cookie)",
    ],
    [
      "a refused sign-in",
      `?error=access_denied&state=${SECRET_STATE}`,
      { [CMS_OAUTH_STATE_COOKIE]: SECRET_STATE },
      "[cms-oauth] callback failed: AUTH_DENIED (access_denied)",
    ],
    [
      "an odd error parameter (not logged as such)",
      `?error=%3Cscript%3E&state=${SECRET_STATE}`,
      { [CMS_OAUTH_STATE_COOKIE]: SECRET_STATE },
      "[cms-oauth] callback failed: AUTH_DENIED (other)",
    ],
    [
      "a made-up lower-case error code (not logged as such)",
      `?error=made_up_word&state=${SECRET_STATE}`,
      { [CMS_OAUTH_STATE_COOKIE]: SECRET_STATE },
      "[cms-oauth] callback failed: AUTH_DENIED (other)",
    ],
    [
      "no code",
      `?state=${SECRET_STATE}`,
      { [CMS_OAUTH_STATE_COOKIE]: SECRET_STATE },
      "[cms-oauth] callback failed: MISSING_CODE",
    ],
  ])("logs one line for %s", async (_, query, jar, line) => {
    const logs = await warnings(() => callbackWith(query, jar));
    expect(logs).toEqual([line]);
  });

  it.each([
    [
      "GitHub's error code",
      () => Response.json({ error: "incorrect_client_credentials" }),
      "[cms-oauth] callback failed: TOKEN_REQUEST_FAILED (incorrect_client_credentials)",
    ],
    [
      "GitHub's HTTP status",
      () => new Response("down", { status: 503 }),
      "[cms-oauth] callback failed: TOKEN_REQUEST_FAILED (HTTP 503)",
    ],
    [
      "a malformed answer",
      () => new Response("not json"),
      "[cms-oauth] callback failed: MALFORMED_RESPONSE",
    ],
  ])("logs %s when the token swap fails", async (_, answer, line) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer()),
    );
    const logs = await warnings(() =>
      callbackWith(`?code=${SECRET_CODE}&state=${SECRET_STATE}`, {
        [CMS_OAUTH_STATE_COOKIE]: SECRET_STATE,
      }),
    );
    expect(logs).toEqual([line]);
  });

  it("logs nothing on success, and never a token, code, state or IP", async () => {
    githubAnswers(Response.json({ access_token: "gho_secret_token" }));
    const success = await warnings(() =>
      callbackWith(`?code=${SECRET_CODE}&state=${SECRET_STATE}`, {
        [CMS_OAUTH_STATE_COOKIE]: SECRET_STATE,
      }),
    );
    expect(success).toEqual([]);

    Object.assign(env, { CMS_OAUTH_RATE_LIMIT: { limit: async () => ({ success: false }) } });
    const all = await warnings(async () => {
      await callbackWith(`?code=${SECRET_CODE}&state=${SECRET_STATE}`, {});
      await call(auth, { url: new URL("/api/cms-oauth/auth", ORIGIN), cookies: makeCookies() });
    });
    expect(all.length).toBeGreaterThan(0);
    for (const line of all) {
      for (const secret of [SECRET_CODE, SECRET_STATE, "gho_secret_token", CLIENT_IP]) {
        expect(line).not.toContain(secret);
      }
    }
  });

  it("logs a not-configured sign-in", async () => {
    Object.assign(env, { GITHUB_OAUTH_CLIENT_ID: undefined });
    const logs = await warnings(() =>
      call(auth, { url: new URL("/api/cms-oauth/auth", ORIGIN), cookies: makeCookies() }),
    );
    expect(logs).toEqual(["[cms-oauth] auth failed: NOT_CONFIGURED"]);
  });
});
