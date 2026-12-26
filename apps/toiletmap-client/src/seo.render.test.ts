// @vitest-environment node
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LooDetail } from "./api/loos";
import { blankLoo } from "./api/loos.testutil";
import { CSP_HEADER, inlineScripts, scriptHash } from "./server/csp/securityHeaders";
import { builtWorker, DIST_CLIENT, hasBuild } from "./test/builtWorker.testutil";
import { env as workerEnv } from "./test/cloudflare-workers.stub";
import { jsonResponse } from "./test/stubs.testutil";

/**
 * Pages, statuses and meta from the built worker (dist/server/entry.mjs): the real 404 on
 * /loos/:id, the toilet's meta and JSON-LD, the 500 page, the CSP's script hashes, robots.txt,
 * the sitemap and RSS.
 *
 * Like render.test.ts this needs `astro build` output: without it, or with a build from before
 * these routes, it is skipped locally and fails in CI (src/test/builtWorker.testutil.ts). The
 * API is a fake service binding (env.API), so nothing leaves the machine; ASSETS serves dist/client, which is where the prerendered 500 page and RSS live.
 */
const built = hasBuild({
  routes: [
    "/",
    "/404",
    "/loos/[id]",
    "/loos/add",
    "/loos/[id]/edit",
    "/loos/[id]/remove",
    "/contributions",
    "/robots.txt",
    "/sitemap.xml",
  ],
  files: ["500.html", "posts/rss.xml"],
});

const SITE = "https://www.toiletmap.org.uk";
const ID = "0123456789abcdef01234567";
const UNKNOWN_ID = "ffffffffffffffffffffffff";

/** A toilet exactly as the contract describes it, so the pages read it without a warning. */
const activeLoo: LooDetail = {
  ...blankLoo(ID),
  name: "Victoria Park",
  area: [{ name: "Tower Hamlets", type: "London Borough" }],
  location: { lat: 51.5362, lng: -0.0392 },
  accessible: true,
  allGender: null,
  men: true,
  women: true,
  children: null,
  babyChange: true,
  radar: true,
  automatic: false,
  noPayment: true,
  paymentDetails: null,
  openingTimes: [["09:00", "17:00"], ["09:00", "17:00"], [], [], [], [], []],
  createdAt: "2024-03-01T09:00:00.000Z",
  updatedAt: "2026-10-01T12:00:00.000Z",
  verifiedAt: "2026-10-01T12:00:00.000Z",
  contributorsCount: 3,
  geohash: "gcpvnfb6w",
  active: true,
};

/** The active toilet with fields the contract does not allow, valued so a leak would show. */
const offContract = (fields: Record<string, unknown>) => () =>
  jsonResponse(200, { ...activeLoo, ...fields });
const SECRET = "secret-value@example.com";

type ApiHandler = (request: Request) => Response | Promise<Response>;

/** The fake toiletmap-server: one active and one removed toilet, everything else 404. */
const defaultApi: ApiHandler = (request) => {
  const { pathname } = new URL(request.url);
  if (pathname === `/api/loos/${ID}`) return jsonResponse(200, activeLoo);
  if (pathname === "/api/loos/bbbbbbbbbbbbbbbbbbbbbbbb") {
    return jsonResponse(200, { ...activeLoo, id: "bbbbbbbbbbbbbbbbbbbbbbbb", active: false });
  }
  if (pathname === "/api/loos/dump") {
    return jsonResponse(200, { data: [[ID, "gcpvn", 9]], count: 1, cursor: "x" });
  }
  return jsonResponse(404, { message: "Not Found" });
};

/** ASSETS: files from dist/client, the way the Workers assets binding serves them. */
const assets = {
  fetch: (input: Request | string): Promise<Response> => {
    const { pathname } = new URL(typeof input === "string" ? input : input.url);
    for (const candidate of [pathname, `${pathname}.html`, `${pathname}/index.html`]) {
      const file = join(DIST_CLIENT, candidate);
      if (existsSync(file) && statSync(file).isFile()) {
        return Promise.resolve(
          new Response(readFileSync(file), {
            headers: { "content-type": candidate.endsWith(".html") ? "text/html" : "text/plain" },
          }),
        );
      }
    }
    return Promise.resolve(new Response("Not found", { status: 404 }));
  },
};

const apiCalls: string[] = [];
/** The Authorization header of each API call, in order. */
const apiAuthorizations: Array<string | null> = [];

const fetchBuilt = async (
  path: string,
  {
    environment = "production",
    api = defaultApi,
    headers,
    origin = "http://localhost:4321",
  }: {
    environment?: string;
    api?: ApiHandler;
    headers?: Record<string, string>;
    origin?: string;
  } = {},
) => {
  const bindings = {
    ASSET: assets,
    ASSETS: assets,
    PUBLIC_API_URL: "https://api.invalid",
    ENVIRONMENT: environment,
    API: {
      fetch: (request: Request) => {
        apiCalls.push(new URL(request.url).pathname);
        apiAuthorizations.push(request.headers.get("authorization"));
        return Promise.resolve(api(request));
      },
    },
  };
  Object.assign(workerEnv, bindings);
  return (await builtWorker()).fetch(new Request(`${origin}${path}`, { headers }), bindings, {
    waitUntil: () => undefined,
  });
};

/** The parsed JSON-LD blocks of a page. */
const jsonLd = (html: string) =>
  [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(
    (match) => JSON.parse(match[1]) as Record<string, unknown>,
  );

/** Whether the map island's serialised props carry the toilet (`initialToilet`). */
const islandHandsOverToilet = (html: string) => /initialToilet&quot;:\[0,\{/.test(html);

afterEach(() => {
  apiCalls.length = 0;
  apiAuthorizations.length = 0;
  vi.restoreAllMocks();
});

describe("/loos/:id in the built worker (needs dist/ from `astro build`; skipped without it)", () => {
  it.skipIf(!built)("an unknown toilet is a real 404, with the site's 404 page", async () => {
    const response = await fetchBuilt(`/loos/${UNKNOWN_ID}`);
    expect(response.status).toBe(404);
    const html = await response.text();
    expect(html).toContain("We can't find that page");
    expect(html).toContain("<title>Toilet Map: Page not found</title>");
    expect(html).toMatch(/<meta name="robots" content="noindex, follow">/);
    expect(apiCalls).toEqual([`/api/loos/${UNKNOWN_ID}`]);
  });

  it.skipIf(!built)("an id that can't exist is a 404 without asking the API", async () => {
    const response = await fetchBuilt(`/loos/${"x".repeat(80)}`);
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("We can't find that page");
    expect(apiCalls).toEqual([]);
  });

  it.skipIf(!built)(
    "an active toilet has its title, description, canonical and JSON-LD",
    async () => {
      const warn = vi.spyOn(console, "warn");
      const response = await fetchBuilt(`/loos/${ID}`);
      expect(response.status).toBe(200);
      expect(warn).not.toHaveBeenCalled();
      const html = await response.text();
      expect(html).toContain("<title>Toilet Map: Victoria Park, Tower Hamlets</title>");
      expect(html).toContain(`<link rel="canonical" href="${SITE}/loos/${ID}">`);
      expect(html).toContain(`<meta property="og:url" content="${SITE}/loos/${ID}">`);
      expect(html).toContain(
        '<meta property="og:title" content="Toilet Map: Victoria Park, Tower Hamlets">',
      );
      expect(html).toMatch(
        /<meta name="description" content="Public toilet in Tower Hamlets: [^"]+">/,
      );
      expect(html).not.toContain('name="robots"');
      const [outer] = jsonLd(html);
      const graph = outer["@graph"] as Record<string, unknown>[];
      expect(graph.map((node) => node["@type"])).toEqual(["WebPage", "PublicToilet"]);
      const data = graph[1];
      expect(data.geo).toEqual({
        "@type": "GeoCoordinates",
        latitude: 51.5362,
        longitude: -0.0392,
      });
      // The toilet's name in the server-rendered <h1>, not a generic one.
      expect(html).toMatch(
        /<h1 class="visually-hidden"[^>]*>Victoria Park, Tower Hamlets: public toilet<\/h1>/,
      );
      // Still the map page, with the panel opening on this toilet.
      expect(html).toContain('class="map-page"');
      expect(html).toContain(ID);
      // Handed to the island, which opens it without fetching it again.
      expect(islandHandsOverToilet(html)).toBe(true);
    },
  );

  it.skipIf(!built)("a removed toilet is 200 but noindex, with no JSON-LD", async () => {
    const response = await fetchBuilt("/loos/bbbbbbbbbbbbbbbbbbbbbbbb");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<meta name="robots" content="noindex, follow">');
    expect(html).toContain("<title>Toilet Map: Removed: Victoria Park, Tower Hamlets</title>");
    expect(jsonLd(html)).toEqual([]);
    // noindex, so no canonical (mixed signals otherwise).
    expect(html).not.toContain('rel="canonical"');
  });

  it.skipIf(!built)("when the API is down the map still renders, with generic meta", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await fetchBuilt(`/loos/${ID}`, { api: () => jsonResponse(503, {}) });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("<title>Toilet Map</title>");
    expect(html).toContain(`<link rel="canonical" href="${SITE}/loos/${ID}">`);
    expect(html).toContain('class="map-page"');
    // Nothing to hand over: the island asks the API itself.
    expect(islandHandsOverToilet(html)).toBe(false);
  });

  it.skipIf(!built).each([`/loo/${ID}`, "/no-such-page"])(
    "%s is a path the site does not serve: the 404 page, no redirect",
    async (path) => {
      const response = await fetchBuilt(path);
      expect(response.status).toBe(404);
      expect(response.headers.get("location")).toBeNull();
      expect(await response.text()).toContain("<title>Toilet Map: Page not found</title>");
      expect(apiCalls).toEqual([]);
    },
  );

  it.skipIf(!built)("the edit page 404s an unknown toilet with the site's 404 page", async () => {
    const response = await fetchBuilt(`/loos/${UNKNOWN_ID}/edit`);
    expect(response.status).toBe(404);
    expect(await response.text()).toContain("We can't find that page");
  });

  it.skipIf(!built)(
    "the edit page answers 500 with the site's error page when the API fails",
    async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const response = await fetchBuilt(`/loos/${ID}/edit`, { api: () => jsonResponse(500, {}) });
      expect(response.status).toBe(500);
      const html = await response.text();
      expect(html).toContain("Something went wrong");
      expect(html).toContain("<title>Toilet Map: Something went wrong</title>");
    },
  );

  it.skipIf(!built)(
    "a toilet with fields off the contract still renders, and the warning names fields and codes only",
    async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const response = await fetchBuilt(`/loos/${ID}`, {
        api: offContract({ accessible: SECRET, notes: { text: SECRET } }),
      });
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("<title>Toilet Map: Victoria Park, Tower Hamlets</title>");
      // Fields read as unknown aren't handed to the island: it fetches the toilet itself.
      expect(islandHandsOverToilet(html)).toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
      const message = warn.mock.calls[0].join(" ");
      expect(message).toBe(
        `Loo ${ID} for the details page: read as unknown: accessible (invalid_type), notes (invalid_type)`,
      );
      expect(message).not.toContain(SECRET);
    },
  );

  it.skipIf(!built)("the edit page answers 500 when any field is off the contract", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await fetchBuilt(`/loos/${ID}/edit`, {
      api: offContract({ babyChange: SECRET }),
    });
    expect(response.status).toBe(500);
    expect(error.mock.calls.flat().join(" ")).toContain("needs babyChange");
  });

  it.skipIf(!built)(
    "the report page answers 500 when updatedAt or active is off the contract",
    async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      for (const fields of [{ updatedAt: 42 }, { active: SECRET }]) {
        const response = await fetchBuilt(`/loos/${ID}/remove`, { api: offContract(fields) });
        expect(response.status, Object.keys(fields)[0]).toBe(500);
      }
    },
  );

  it.skipIf(!built)(
    "the report page still renders when another field is off the contract",
    async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const response = await fetchBuilt(`/loos/${ID}/remove`, {
        api: offContract({ babyChange: SECRET }),
      });
      expect(response.status).toBe(200);
    },
  );

  it.skipIf(!built)("preview deployments are never indexed", async () => {
    const html = await (await fetchBuilt(`/loos/${ID}`, { environment: "preview" })).text();
    expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
  });

  it.skipIf(!built)("the home page describes the WebSite and Organization", async () => {
    const response = await fetchBuilt("/");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("<title>Toilet Map: Find public toilets near you</title>");
    expect(html).toMatch(/<h1 class="visually-hidden"[^>]*>Find public toilets near you<\/h1>/);
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png">');
    // No picture of its own: the logo, on a small card.
    expect(html).toContain(`<meta property="og:image" content="${SITE}/apple-touch-icon.png">`);
    expect(html).toContain('<meta name="twitter:card" content="summary">');
    const [outer] = jsonLd(html);
    const graph = outer["@graph"] as Record<string, unknown>[];
    expect(graph.map((node) => node["@type"])).toEqual(["WebSite", "Organization"]);
  });
});

describe("the live site can be indexed (needs dist/; skipped without it)", () => {
  // A stray noindex on the real domain would take the site out of search results.
  it.skipIf(!built).each(["/", `/loos/${ID}`, "/explorer", "/contact"])(
    "production on the real domain serves %s with no noindex, and itself as canonical",
    async (path) => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const response = await fetchBuilt(path, { origin: SITE });
      expect(response.status).toBe(200);
      expect(response.headers.get("x-robots-tag")).toBeNull();
      const html = await response.text();
      expect(html).not.toContain('name="robots"');
      expect(html).toContain(`<link rel="canonical" href="${SITE}${path}">`);
    },
  );

  // Prerendered pages fix their robots tag at build time, and their headers come from _headers.
  it
    .skipIf(!built)
    .each([
      "about",
      "privacy",
      "app",
      "app/privacy",
      "posts",
      "posts/loos-in-the-news",
      "dataset/reference",
      "developers",
    ])("a production build's /%s has no noindex, and itself as canonical", (page) => {
    const html = readFileSync(join(DIST_CLIENT, `${page}.html`), "utf8");
    expect(html).not.toContain('name="robots"');
    expect(html).toContain(`<link rel="canonical" href="${SITE}/${page}">`);
  });

  it.skipIf(!built)("_headers sends X-Robots-Tag for the CMS only", () => {
    let rule = "";
    const rules: string[] = [];
    for (const line of readFileSync(join(DIST_CLIENT, "_headers"), "utf8").split("\n")) {
      if (/^[^\s#]/.test(line)) rule = line.trim();
      else if (/^\s+x-robots-tag:/i.test(line)) rules.push(rule);
    }
    expect(rules).toEqual(["/cms", "/cms/*"]);
  });

  it.skipIf(!built)("/explorer/ is a 301 to /explorer, with its query", async () => {
    const response = await fetchBuilt("/explorer/?q=park");
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe("/explorer?q=park");
    expect(apiCalls).toEqual([]);
  });
});

describe("inline scripts in the built worker (needs dist/; skipped without it)", () => {
  // The build checks prerendered pages' inline scripts (src/integrations/securityHeaders.ts);
  // these pages are rendered by the worker, whose CSP comes from src/middleware.ts.
  it.skipIf(!built).each(["/", `/loos/${ID}`])(
    "%s: the CSP allows every inline script the page carries",
    async (path) => {
      const response = await fetchBuilt(path);
      expect(response.status).toBe(200);
      const scripts = inlineScripts(await response.text());
      // Astro's island loader at least: without one the check below proves nothing.
      expect(scripts.length).toBeGreaterThan(0);
      const scriptSrc =
        response.headers
          .get(CSP_HEADER)
          ?.split(";")
          .map((directive) => directive.trim().split(/\s+/))
          .find(([name]) => name === "script-src") ?? [];
      const hashes = await Promise.all(scripts.map(scriptHash));
      expect(hashes.filter((hash) => !scriptSrc.includes(hash))).toEqual([]);
    },
  );
});

describe("robots.txt, sitemap and RSS in the built worker (needs dist/; skipped without it)", () => {
  it.skipIf(!built)("robots.txt points at the sitemap in production", async () => {
    const response = await fetchBuilt("/robots.txt");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/plain");
    const text = await response.text();
    expect(text).toContain("Disallow: /loos/*/edit");
    // Its noindex has to be seen (src/utils/robots.ts).
    expect(text).not.toContain("Disallow: /loos/add");
    expect(text).toContain(`Sitemap: ${SITE}/sitemap.xml`);
  });

  it.skipIf(!built)("robots.txt turns everyone away on a preview", async () => {
    const text = await (await fetchBuilt("/robots.txt", { environment: "preview" })).text();
    expect(text.split("\n")).toContain("Disallow: /");
    expect(text).not.toContain("Sitemap:");
  });

  it.skipIf(!built)("the sitemap lists the home page and the active toilets", async () => {
    const response = await fetchBuilt("/sitemap.xml");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8");
    expect(response.headers.get("cache-control")).toContain("max-age=3600");
    const xml = await response.text();
    expect(xml).toContain(`<url><loc>${SITE}/</loc></url>`);
    expect(xml).toContain(`<url><loc>${SITE}/dataset</loc></url>`);
    expect(xml).toContain(`<url><loc>${SITE}/dataset/reference</loc></url>`);
    expect(xml).toContain(`<url><loc>${SITE}/loos/${ID}</loc></url>`);
    // Private and per visitor.
    expect(xml).not.toContain("/contributions");
    expect(apiCalls).toEqual(["/api/loos/dump"]);
  });

  it.skipIf(!built)("the sitemap is a 503 to retry when the API is down", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await fetchBuilt("/sitemap.xml", { api: () => jsonResponse(500, {}) });
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBeTruthy();
  });

  it.skipIf(!built)("the RSS feed is built as a well-formed channel", () => {
    const xml = readFileSync(join(DIST_CLIENT, "posts/rss.xml"), "utf8");
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain("<channel>");
    expect(xml).toContain(`<atom:link href="${SITE}/posts/rss.xml"`);
  });
});

describe("/contributions in the built worker (needs dist/; skipped without it)", () => {
  const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const token = (exp: number) =>
    `${b64url({ alg: "RS256" })}.${b64url({ sub: "auth0|someone", exp })}.signature`;
  const LIVE = token(Math.floor(Date.now() / 1000) + 3600);
  const signedIn = (accessToken = LIVE) => ({
    cookie: `__Host-signed_in=1; __Host-access_token=${accessToken}`,
  });
  const SIGN_IN = `/auth/login?returnTo=${encodeURIComponent("/contributions")}`;

  const answer =
    (body: unknown, status = 200): ApiHandler =>
    (request) =>
      new URL(request.url).pathname === "/api/contributions"
        ? jsonResponse(status, body)
        : defaultApi(request);
  const CONTRIBUTIONS = {
    summary: { added: 0, edited: 1, removed: 0, restored: 0, confirmed: 0 },
    awaiting: [],
    changes: [{ looId: ID, name: "Victoria Park", kind: "edited", at: "2026-12-01T10:00:00.000Z" }],
    nextBefore: null,
  };

  it.skipIf(!built).each([
    ["signed out", {}],
    ["with an expired session", signedIn(token(1))],
  ])("%s, sends the visitor to sign in and back, without asking the API", async (_, headers) => {
    const response = await fetchBuilt("/contributions", { headers });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(SIGN_IN);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(apiCalls).toEqual([]);
  });

  it.skipIf(!built)(
    "sends the visitor to sign in when the API no longer accepts the session",
    async () => {
      const response = await fetchBuilt("/contributions", {
        headers: signedIn(),
        api: answer({ message: "Unauthorized" }, 401),
      });
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe(SIGN_IN);
    },
  );

  it.skipIf(!built)(
    "answers 500 with the site's error page when the API fails, as the edit page does",
    async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const response = await fetchBuilt("/contributions", {
        headers: signedIn(),
        api: answer({}, 500),
      });
      expect(response.status).toBe(500);
      expect(await response.text()).toContain("Something went wrong");
    },
  );

  it.skipIf(!built)(
    "lists the visitor's contributions: noindex, never cached, one h1",
    async () => {
      const response = await fetchBuilt("/contributions", {
        headers: signedIn(),
        api: answer(CONTRIBUTIONS),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const html = await response.text();
      expect(html).toContain("<title>Toilet Map: Your contributions</title>");
      expect(html).toContain('<meta name="robots" content="noindex, follow">');
      expect(html.match(/<h1[\s>]/g)).toHaveLength(1);
      expect(html).toMatch(/<h1[^>]*>Your contributions<\/h1>/);
      expect(html).toContain("Waiting for review");
      expect(html).toContain(`<a href="/loos/${ID}">Victoria Park</a>`);
      // Asked with the session's token; the header links to the page for a signed-in visitor.
      expect(apiCalls).toEqual(["/api/contributions"]);
      expect(apiAuthorizations).toEqual([`Bearer ${LIVE}`]);
      expect(html).toContain('href="/contributions"');
    },
  );
});

describe("the sign-in prompt in place of the add, edit and report forms (built worker; skipped without it)", () => {
  /** A fake server whose write-access lets a signed-in caller's changes go live. */
  const apiForSignedIn: ApiHandler = (request) =>
    new URL(request.url).pathname === "/api/loos/write-access"
      ? jsonResponse(200, { direct: true })
      : defaultApi(request);
  const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signedIn = () => ({
    cookie: `__Host-signed_in=1; __Host-access_token=${b64url({ alg: "RS256" })}.${b64url({
      sub: "auth0|someone",
      exp: Math.floor(Date.now() / 1000) + 3600,
    })}.signature`,
  });
  const loginLink = (returnTo: string) =>
    `href="/auth/login?returnTo=${encodeURIComponent(returnTo).replaceAll("&", "&amp;")}"`;
  const h1s = (html: string) => [...html.matchAll(/<h1[\s>]/g)].length;
  /** The form's island (client:only), which the prompt never loads. */
  const hasForm = (html: string, component: string) =>
    new RegExp(`component-url="[^"]*${component}`).test(html);

  it.skipIf(!built)(
    "/loos/add: the prompt at the same URL, noindex, returning with the query, without asking the API",
    async () => {
      const path = "/loos/add?lat=51.507351&lng=-0.127758";
      const response = await fetchBuilt(path, { api: apiForSignedIn });
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("<title>Toilet Map: Sign in to contribute</title>");
      expect(html).toContain('<meta name="robots" content="noindex, follow">');
      expect(h1s(html)).toBe(1);
      expect(html).toMatch(/<h1[^>]*>Want to contribute toilet data\?<\/h1>/);
      expect(html).toContain("To add a toilet to the map, sign in or create an account.");
      expect(html).toContain(loginLink(path));
      expect(html).toContain("Sign in or create an account");
      expect(html).toContain("shopping centre toilets");
      expect(html).toContain('href="/contact"');
      expect(html).not.toContain("gbtoiletmap@gmail.com");
      expect(html).toMatch(
        /send us toilet details or tell us about a problem through our <a[^>]*>contact form<\/a>\.\s*<\/p>/,
      );
      expect(hasForm(html, "LooForm")).toBe(false);
      // Signed out: the answer is always the prompt, so nothing is asked.
      expect(apiCalls).toEqual([]);
    },
  );

  it.skipIf(!built)("/loos/:id/edit: the prompt, naming the toilet and its Yes", async () => {
    const path = `/loos/${ID}/edit?from=panel`;
    const response = await fetchBuilt(path, { api: apiForSignedIn });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('<meta name="robots" content="noindex, follow">');
    expect(html).toContain("To edit Victoria Park, sign in or create an account.");
    expect(html).toContain(loginLink(path));
    expect(html).toContain(`href="/loos/${ID}"`);
    expect(html).toContain(`href="/contact?loo=${ID}"`);
    // Words and links keep their spaces.
    expect(html).toMatch(
      /tell us about a problem with this toilet through our <a[^>]*>contact form<\/a>\. If the details on <a[^>]*>its page<\/a> are right/,
    );
    expect(html).toContain("“Yes”");
    expect(hasForm(html, "LooForm")).toBe(false);
    // Only the toilet is loaded, for its name.
    expect(apiCalls).toEqual([`/api/loos/${ID}`]);
  });

  it.skipIf(!built)("/loos/:id/remove: the prompt, for a report", async () => {
    const response = await fetchBuilt(`/loos/${ID}/remove`, { api: apiForSignedIn });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("To report a problem with Victoria Park, sign in or create an account.");
    expect(html).toContain(loginLink(`/loos/${ID}/remove`));
    expect(hasForm(html, "ReportProblem")).toBe(false);
  });

  it.skipIf(!built)("an unknown toilet is still a 404, not the prompt", async () => {
    const response = await fetchBuilt(`/loos/${UNKNOWN_ID}/edit`, { api: apiForSignedIn });
    expect(response.status).toBe(404);
  });

  it.skipIf(!built)("an expired session gets the prompt too", async () => {
    const expired = `${b64url({ alg: "RS256" })}.${b64url({ sub: "auth0|someone", exp: 1 })}.signature`;
    const html = await (
      await fetchBuilt(`/loos/${ID}/edit`, {
        api: apiForSignedIn,
        headers: { cookie: `__Host-signed_in=1; __Host-access_token=${expired}` },
      })
    ).text();
    expect(html).toContain("Want to contribute toilet data?");
    expect(hasForm(html, "LooForm")).toBe(false);
  });

  it.skipIf(!built)(
    "a signed-in visitor gets the form, asking the API with their token",
    async () => {
      for (const path of [`/loos/${ID}/edit`, "/loos/add", `/loos/${ID}/remove`]) {
        const html = await (
          await fetchBuilt(path, { api: apiForSignedIn, headers: signedIn() })
        ).text();
        expect(html).not.toContain("Want to contribute toilet data?");
        expect(hasForm(html, path.endsWith("/remove") ? "ReportProblem" : "LooForm")).toBe(true);
      }
      const writeAccessAuthorizations = apiAuthorizations.filter(
        (_, i) => apiCalls[i] === "/api/loos/write-access",
      );
      expect(writeAccessAuthorizations).toHaveLength(3);
      for (const value of writeAccessAuthorizations) expect(value).toMatch(/^Bearer /);
    },
  );

  it.skipIf(!built)(
    "the toilet's page tells the panel a signed-out visitor must sign in to restore",
    async () => {
      // Signed out: no write-access question; restore offers sign-in ("Yes" needs no account).
      const signedOut = await (await fetchBuilt(`/loos/${ID}`, { api: apiForSignedIn })).text();
      expect(signedOut).toContain("signInRequired&quot;:[0,true]");
      expect(apiCalls).not.toContain("/api/loos/write-access");

      const html = await (
        await fetchBuilt(`/loos/${ID}`, { api: apiForSignedIn, headers: signedIn() })
      ).text();
      expect(html).toContain("signInRequired&quot;:[0,false]");
      expect(apiCalls).toContain("/api/loos/write-access");
    },
  );
});
