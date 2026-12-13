// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { builtWorker, hasBuild } from "./test/builtWorker.testutil";
import { env as workerEnv } from "./test/cloudflare-workers.stub";

/**
 * Plausible wiring in the built worker (dist/server/entry.mjs): the script tag on pages,
 * and /api/event reaching its own route rather than the generic /api proxy.
 *
 * Like render.test.ts this needs `astro build` output: without it, or with a build from
 * before the analytics routes, it is skipped locally and fails in CI
 * (src/test/builtWorker.testutil.ts).
 */
const builtWithAnalytics = hasBuild({ routes: ["/", "/api/event", "/js/p.js"] });

const fetchBuilt = async (request: Request, extra: Record<string, unknown> = {}) => {
  const bindings = {
    ASSET: { fetch: async () => new Response("Not found", { status: 404 }) },
    ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
    PUBLIC_API_URL: "https://toiletmap-server.gbtoiletmap.workers.dev",
    ENVIRONMENT: "production",
    ...extra,
  };
  Object.assign(workerEnv, bindings);
  return (await builtWorker()).fetch(request, bindings, { waitUntil: () => undefined });
};

afterEach(() => {
  workerEnv.PLAUSIBLE_DOMAIN = undefined;
  vi.restoreAllMocks();
});

describe("Plausible in the built worker (needs dist/ from `astro build`; skipped without it)", () => {
  it.skipIf(!builtWithAnalytics)("emits nothing when PLAUSIBLE_DOMAIN is unset", async () => {
    const page = await fetchBuilt(new Request("http://localhost:4321/"));
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).not.toContain("/js/p.js");
    expect(html).not.toContain("data-domain");
    expect(html).not.toMatch(/plausible/i);

    const script = await fetchBuilt(new Request("http://localhost:4321/js/p.js"));
    expect(script.status).toBe(404);
  });

  it.skipIf(!builtWithAnalytics)("adds the first-party script tag when set", async () => {
    const page = await fetchBuilt(new Request("http://localhost:4321/"), {
      PLAUSIBLE_DOMAIN: "toiletmap.org.uk",
    });
    const html = await page.text();
    const tag = html.match(/<script[^>]*src="\/js\/p\.js"[^>]*>/)?.[0] ?? "";
    expect(tag).toContain("defer");
    expect(tag).toContain('data-domain="toiletmap.org.uk"');
    expect(tag).toContain('data-api="/api/event"');

    const gpc = await fetchBuilt(
      new Request("http://localhost:4321/", { headers: { "sec-gpc": "1" } }),
      { PLAUSIBLE_DOMAIN: "toiletmap.org.uk" },
    );
    expect(await gpc.text()).not.toContain("/js/p.js");
  });

  it.skipIf(!builtWithAnalytics)(
    "routes POST /api/event to plausible.io, not the generic API proxy",
    async () => {
      const upstream = vi
        .spyOn(globalThis, "fetch")
        .mockImplementation(async () => new Response("ok", { status: 202 }));
      const response = await fetchBuilt(
        new Request("http://localhost:4321/api/event", {
          method: "POST",
          headers: {
            origin: "http://localhost:4321",
            "content-type": "text/plain",
            "cf-connecting-ip": "203.0.113.7",
            "user-agent": "Mozilla/5.0 (test)",
          },
          body: JSON.stringify({
            n: "pageview",
            u: "http://localhost:4321/",
            d: "toiletmap.org.uk",
          }),
        }),
        { PLAUSIBLE_DOMAIN: "toiletmap.org.uk" },
      );
      expect(response.status).toBe(202);
      const forwarded = upstream.mock.calls.map(([input]) =>
        input instanceof Request ? input : new Request(input),
      );
      expect(forwarded.map((request) => request.url)).toEqual(["https://plausible.io/api/event"]);
      expect(forwarded[0].headers.get("x-forwarded-for")).toBe("203.0.113.7");
    },
  );
});
