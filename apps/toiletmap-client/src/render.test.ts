// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { env as workerEnv } from "./test/cloudflare-workers.stub";
import { FakeDatasetBucket } from "./test/r2-fake";
import { DATASET_COLUMNS, DATASET_FIELD_GROUPS } from "./utils/datasetFields";

/**
 * Smoke test for the built Cloudflare worker (dist/server/entry.mjs).
 *
 * It needs `astro build` output, so it is skipped (and reported as skipped, not
 * silently passed) when dist/ is missing, e.g. in a plain `pnpm test` run. CI's
 * client build job runs `pnpm test` after `pnpm build` so it runs there.
 *
 * The built worker imports `cloudflare:workers`; vitest.config.ts aliases that to
 * ./test/cloudflare-workers.stub.ts, whose `env` this test fills in.
 */
const entryPath = resolve(import.meta.dirname, "../dist/server/entry.mjs");
const distExists = existsSync(entryPath);

describe("Client Worker SSR HTML Render", () => {
  it.skipIf(!distExists)(
    "renders valid HTML page and never returns [object Object] (needs dist/ from `astro build`; skipped without it)",
    async () => {
      const bindings = {
        ASSET: { fetch: async () => new Response("Not found", { status: 404 }) },
        ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
        PUBLIC_API_URL: "https://toiletmap-server.gbtoiletmap.workers.dev",
      };
      Object.assign(workerEnv, bindings);

      const entry = (await import(/* @vite-ignore */ pathToFileURL(entryPath).href)) as {
        default: { fetch: (req: Request, env: unknown, ctx: unknown) => Promise<Response> };
      };
      const handler = entry.default;

      const req = new Request("http://localhost:4321/");
      const ctx = {
        waitUntil: () => {
          /* noop */
        },
      };

      const res = await handler.fetch(req, bindings, ctx);
      expect(res.status).toBe(200);

      const text = await res.text();
      expect(text).not.toBe("[object Object]");
      expect(text).not.toContain("[object Object]");
      expect(text.toLowerCase()).toContain("<!doctype html>");
    },
  );

  it.skipIf(!distExists)(
    "routes the legacy GraphQL URLs /api and /api/ to the server's /api/graphql without credentials (needs dist/)",
    async () => {
      const upstream: Request[] = [];
      const bindings = {
        ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
        PUBLIC_API_URL: "https://toiletmap-server.gbtoiletmap.workers.dev",
        API: {
          fetch: (request: Request) => {
            upstream.push(request);
            return Promise.resolve(
              new Response('{"data":{"__typename":"Query"}}', {
                headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
              }),
            );
          },
        },
      };
      Object.assign(workerEnv, bindings);
      const entry = (await import(/* @vite-ignore */ pathToFileURL(entryPath).href)) as {
        default: { fetch: (req: Request, env: unknown, ctx: unknown) => Promise<Response> };
      };
      const ctx = { waitUntil: () => undefined };

      const flutter = await entry.default.fetch(
        new Request("https://www.toiletmap.org.uk/api/?query=%7B__typename%7D", {
          headers: { cookie: "access_token=secret" },
        }),
        bindings,
        ctx,
      );
      expect(flutter.status).toBe(200);
      expect(flutter.headers.get("access-control-allow-origin")).toBe("*");
      const post = await entry.default.fetch(
        new Request("https://www.toiletmap.org.uk/api", {
          method: "POST",
          headers: {
            origin: "https://explorer.toiletmap.org.uk",
            "content-type": "application/json",
            cookie: "access_token=secret",
          },
          body: '{"query":"{ __typename }"}',
        }),
        bindings,
        ctx,
      );
      expect(post.status).toBe(200);

      expect(upstream.map((request) => [request.method, new URL(request.url).pathname])).toEqual([
        ["GET", "/api/graphql"],
        ["POST", "/api/graphql"],
      ]);
      for (const request of upstream) {
        expect(request.headers.get("cookie")).toBeNull();
        expect(request.headers.get("authorization")).toBeNull();
      }
      Object.assign(workerEnv, { API: undefined });
    },
  );

  describe("/dataset/reference (needs dist/)", () => {
    // Prerendered: a static file in dist/client, served before the worker.
    const file = resolve(import.meta.dirname, "../dist/client/dataset/reference.html");
    const built = existsSync(file);

    it.skipIf(!built)(
      "lists every field, keeps the header row in a closed <details> and links back",
      () => {
        const html = readFileSync(file, "utf8");
        expect(html).toContain("<title>Dataset Reference – Toilet Map</title>");
        expect(html).toMatch(/<h1[^>]*>Dataset Reference<\/h1>/);
        expect(html).toContain(
          '<link rel="canonical" href="https://www.toiletmap.org.uk/dataset/reference">',
        );
        expect(html).toMatch(/href="\/dataset"[^>]*>dataset page<\/a>/);
        for (const field of DATASET_COLUMNS) {
          expect(html, field).toMatch(new RegExp(`<dt[^>]*><code[^>]*>${field}</code>`));
        }
        // Each group has its own id, and a link to it at the top of the Fields section.
        for (const group of DATASET_FIELD_GROUPS) {
          expect(html, group.id).toMatch(new RegExp(`<h3 id="${group.id}"`));
          expect(html, group.id).toContain(`href="#${group.id}"`);
        }
        // The whole CSV header row, in the files' order, inside a native <details> that
        // starts closed.
        const details = html.match(/<details\b[^>]*>[\s\S]*?<\/details>/)?.[0] ?? "";
        expect(details).not.toMatch(/<details\b[^>]*\bopen\b/);
        expect(details).toMatch(
          new RegExp(
            `<summary[^>]*>Show the header row \\(${DATASET_COLUMNS.length} columns\\)</summary>`,
          ),
        );
        expect(details).toContain(DATASET_COLUMNS.join(","));
        expect(html.split(DATASET_COLUMNS.join(","))).toHaveLength(2);
        // The six CSV rules.
        const csv = html.slice(html.search(/<h3 id="format-csv"/));
        expect(csv.match(/<ul[^>]*>[\s\S]*?<\/ul>/)?.[0].match(/<li\b/g)).toHaveLength(6);
        // Fields first, then the file format.
        expect(html.search(/<h2 id="fields"/)).toBeGreaterThan(0);
        expect(html.search(/<h2 id="file-format"/)).toBeGreaterThan(html.search(/<h2 id="fields"/));
        // Private columns are not part of the dataset.
        expect(html).not.toContain("removal_reason");
        expect(html).not.toMatch(/<code[^>]*>contributors<\/code>/);
        // The site's CSP: no inline script or style attributes.
        expect(html).not.toMatch(/\sstyle="/);
        expect(html).toMatch(/<footer[\s>]/);
      },
    );
  });

  describe("/dataset (needs dist/)", () => {
    type Handler = { fetch: (req: Request, env: unknown, ctx: unknown) => Promise<Response> };
    const ctx = { waitUntil: () => undefined };
    const loadWorker = async () =>
      ((await import(/* @vite-ignore */ pathToFileURL(entryPath).href)) as { default: Handler })
        .default;
    const baseBindings = {
      ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
      PUBLIC_API_URL: "https://toiletmap-server.gbtoiletmap.workers.dev",
    };
    const manifest = {
      schemaVersion: 1,
      generatedAt: "2026-11-18T00:17:00.000Z",
      date: "2026-11-18",
      rowCount: 15_432,
      licence: "CC-BY-4.0",
      files: [
        {
          name: "toilets.json",
          format: "json",
          key: "latest/toilets.json",
          archiveKey: "archive/2026-11-18/toilets.json",
          contentType: "application/json; charset=utf-8",
          size: 9_120_000,
          sha256: "a".repeat(64),
        },
        {
          name: "toilets.csv",
          format: "csv",
          key: "latest/toilets.csv",
          archiveKey: "archive/2026-11-18/toilets.csv",
          contentType: "text/csv; charset=utf-8",
          size: 7_944_338,
          sha256: "b".repeat(64),
        },
      ],
      archives: ["2026-11-18", "2026-11-17"],
    };

    it.skipIf(!distExists)("lists the downloads, archive, licence and contents", async () => {
      const bucket = new FakeDatasetBucket();
      bucket.put("latest/manifest.json", JSON.stringify(manifest));
      const bindings = { ...baseBindings, EXPORTS: bucket };
      Object.assign(workerEnv, bindings);
      try {
        const worker = await loadWorker();
        const res = await worker.fetch(
          new Request("https://www.toiletmap.org.uk/dataset"),
          bindings,
          ctx,
        );
        expect(res.status).toBe(200);
        const html = await res.text();
        expect(html).toMatch(/<h1[^>]*>Toilet Data<\/h1>/);
        expect(html).toMatch(/href="\/dataset\/latest\/toilets\.json"[^>]*>\s*JSON \(9\.12 MB\)/);
        expect(html).toMatch(/href="\/dataset\/latest\/toilets\.csv"[^>]*>\s*CSV \(7\.94 MB\)/);
        expect(html).toContain("18/11/2026, 00:17");
        expect(html).toContain("15,432");
        expect(html).toContain('href="/dataset/archive/2026-11-17/toilets.csv"');
        expect(html).toContain("<title>Our Data – Toilet Map</title>");
        expect(html).toContain(
          '<link rel="canonical" href="https://www.toiletmap.org.uk/dataset">',
        );
        // The site's own header and footer (SiteChrome).
        expect(html).toMatch(/<footer[\s>]/);
        // Each archive link names its day for screen readers.
        expect(html).toMatch(
          /href="\/dataset\/archive\/2026-11-17\/toilets\.json"[^>]*>\s*JSON<span class="visually-hidden"[^>]*> for 2026-11-17<\/span>/,
        );
        expect(html).toMatch(/each day, at <code[^>]*>\/dataset\/archive\//);
        // What is in the files, in short, with counts from the field list and a link to the
        // reference. The fields themselves and the file format are only on the reference.
        expect(html).toContain(
          `Each record has ${DATASET_COLUMNS.length - 2} fields, in ${DATASET_FIELD_GROUPS.length} groups: the toilet, location, who can use it,`,
        );
        expect(html).toMatch(/href="\/dataset\/reference"[^>]*>dataset reference<\/a> lists every/);
        // The page ends by pointing at the API, for lookups that need no download.
        expect(html).toMatch(/href="\/developers"[^>]*>Toilet Map API<\/a>/);
        expect(html).not.toMatch(/<dt[\s>]/);
        expect(html).not.toMatch(/<h2 id="(?:fields|file-format)"/);
        expect(html).not.toContain(DATASET_COLUMNS.slice(0, 4).join(","));
        // The manifest sentence names what the manifest holds.
        expect(html).toContain(
          "the size and SHA-256 checksum of each file, and the licence, with the attribution",
        );
        // What it is, the downloads, then the licence, and only then the detail.
        const at = (pattern: RegExp) => html.search(pattern);
        const order = [
          at(/<h1[^>]*>Toilet Data/),
          at(/data-dataset-download="json"/),
          at(/<h2 id="licence-info"/),
          at(/<h2 id="file-contents"/),
          at(/<h2 id="archive"/),
        ];
        expect(order.every((index) => index >= 0)).toBe(true);
        expect(order).toEqual([...order].sort((a, b) => a - b));
        // The licence's credit line reads as the manifest's `attribution` does.
        expect(html).toMatch(/© 2025 – <abbr[^>]*>CC BY 4\.0<\/abbr>/);
        // Private columns are not part of the dataset.
        expect(html).not.toContain("removal_reason");
        expect(html).not.toMatch(/<code[^>]*>contributors<\/code>/);
        expect(html).toContain("https://creativecommons.org/licenses/by/4.0/");
        expect(html).toContain("Contains data from the Toilet Map © 2025");
        expect(html).not.toContain("map-page");
      } finally {
        Object.assign(workerEnv, { EXPORTS: undefined });
      }
    });

    it.skipIf(!distExists)("says downloads are temporarily unavailable when R2 fails", async () => {
      const bucket = new FakeDatasetBucket();
      bucket.put("latest/manifest.json", JSON.stringify(manifest));
      bucket.failNextGet = true;
      const bindings = { ...baseBindings, EXPORTS: bucket };
      Object.assign(workerEnv, bindings);
      try {
        const worker = await loadWorker();
        const res = await worker.fetch(
          new Request("https://www.toiletmap.org.uk/dataset"),
          bindings,
          ctx,
        );
        expect(res.status).toBe(200);
        const html = await res.text();
        expect(html).toContain("Downloads are temporarily unavailable");
        expect(html).not.toContain("hasn't been published yet");
      } finally {
        Object.assign(workerEnv, { EXPORTS: undefined });
      }
    });

    it.skipIf(!distExists)(
      "links no manifest or archive before anything is published",
      async () => {
        const bucket = new FakeDatasetBucket();
        const bindings = { ...baseBindings, EXPORTS: bucket };
        Object.assign(workerEnv, bindings);
        try {
          const worker = await loadWorker();
          const res = await worker.fetch(
            new Request("https://www.toiletmap.org.uk/dataset"),
            bindings,
            ctx,
          );
          expect(res.status).toBe(200);
          const html = await res.text();
          expect(html).toContain("hasn't been published yet");
          expect(html).not.toContain('href="/dataset/latest/manifest.json"');
          expect(html).not.toContain("/dataset/archive/");
          // The licence and the link to the reference are still there.
          expect(html).toContain('href="/dataset/reference"');
          expect(html).toContain("Licence Information");
        } finally {
          Object.assign(workerEnv, { EXPORTS: undefined });
        }
      },
    );

    it.skipIf(!distExists)("says downloads are live-site only without the bucket", async () => {
      Object.assign(workerEnv, baseBindings, { EXPORTS: undefined });
      const worker = await loadWorker();
      const page = await worker.fetch(
        new Request("http://localhost:4321/dataset"),
        baseBindings,
        ctx,
      );
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain("Data downloads are only available on the live site");
      expect(html).toContain("Licence Information");

      const file = await worker.fetch(
        new Request("http://localhost:4321/dataset/latest/toilets.csv"),
        baseBindings,
        ctx,
      );
      expect(file.status).toBe(503);

      // The legacy explorer's search lands on the new explorer page, keeping its words.
      const explorer = await worker.fetch(
        new Request("http://localhost:4321/explorer/search?text=x"),
        baseBindings,
        ctx,
      );
      expect(explorer.status).toBe(301);
      expect(explorer.headers.get("location")).toBe("/explorer?q=x");
    });

    it.skipIf(!distExists)("serves a file from the bucket with its headers", async () => {
      const bucket = new FakeDatasetBucket();
      bucket.put("latest/toilets.csv", '"id"\n"a"', {
        contentType: "text/csv; charset=utf-8",
        customMetadata: { date: "2026-11-18" },
      });
      const bindings = { ...baseBindings, EXPORTS: bucket };
      Object.assign(workerEnv, bindings);
      try {
        const worker = await loadWorker();
        const res = await worker.fetch(
          new Request("https://www.toiletmap.org.uk/dataset/latest/toilets.csv"),
          bindings,
          ctx,
        );
        expect(res.status).toBe(200);
        expect(await res.text()).toBe('"id"\n"a"');
        expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
        expect(res.headers.get("content-disposition")).toBe(
          'attachment; filename="toilets-2026-11-18.csv"',
        );
        // The route's own headers survive the security-header middleware, which adds the rest.
        expect(res.headers.get("access-control-allow-origin")).toBe("*");
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");
        expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
        expect(res.headers.get("content-security-policy-report-only")).toBeNull();
        expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
        const etag = res.headers.get("etag") ?? "";
        const notModified = await worker.fetch(
          new Request("https://www.toiletmap.org.uk/dataset/latest/toilets.csv", {
            headers: { "If-None-Match": etag },
          }),
          bindings,
          ctx,
        );
        expect(notModified.status).toBe(304);
        const unknown = await worker.fetch(
          new Request("https://www.toiletmap.org.uk/dataset/_state/run.json"),
          bindings,
          ctx,
        );
        expect(unknown.status).toBe(404);
      } finally {
        Object.assign(workerEnv, { EXPORTS: undefined });
      }
    });
  });

  describe("/explorer (needs dist/)", () => {
    type Handler = { fetch: (req: Request, env: unknown, ctx: unknown) => Promise<Response> };
    const ctx = { waitUntil: () => undefined };
    const counts = {
      active: 12_000,
      removed: 3_000,
      accessible: 6_000,
      noPayment: 9_000,
      babyChange: 3_000,
      radar: 1_200,
      allGender: 600,
      verifiedRecently: 2_400,
    };
    const statistics = {
      generatedAt: "2026-12-01T00:00:00.000Z",
      verifiedWindowDays: 365,
      totals: counts,
      areas: [{ name: "Leeds", type: "Metropolitan District", ...counts }],
      unassigned: { ...counts, active: 0 },
    };
    const search = {
      data: [
        {
          id: "0123456789abcdef01234567",
          name: "Market Street",
          area: [{ name: "Leeds", type: "Metropolitan District" }],
          active: true,
          accessible: true,
          noPayment: true,
          updatedAt: "2026-11-30T10:00:00.000Z",
          verifiedAt: null,
          // Never shown, even if the API were to send them.
          removalReason: "secret removal note",
          contributors: ["Secret Contributor"],
          notes: "secret note text",
        },
      ],
      count: 1,
      total: 1,
      page: 1,
      pageSize: 25,
      hasMore: false,
    };

    const render = async (path: string, answer: (url: URL) => Response) => {
      const upstream: Request[] = [];
      const bindings = {
        ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
        PUBLIC_API_URL: "https://toiletmap-server.gbtoiletmap.workers.dev",
        API: {
          fetch: (request: Request) => {
            upstream.push(request);
            return Promise.resolve(answer(new URL(request.url)));
          },
        },
      };
      Object.assign(workerEnv, bindings);
      const worker = (
        (await import(/* @vite-ignore */ pathToFileURL(entryPath).href)) as { default: Handler }
      ).default;
      const res = await worker.fetch(
        new Request(`https://www.toiletmap.org.uk${path}`, {
          headers: { "cf-connecting-ip": "203.0.113.7" },
        }),
        bindings,
        ctx,
      );
      return { res, html: await res.text(), upstream };
    };
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

    it.skipIf(!distExists)(
      "renders the overview, the list and the areas from the API",
      async () => {
        const { res, html, upstream } = await render("/explorer", (url) =>
          json(url.pathname === "/api/loos/statistics" ? statistics : search),
        );
        expect(res.status).toBe(200);
        expect(html).toContain("<title>Explore the data – Toilet Map</title>");
        expect(html).toContain(
          '<link rel="canonical" href="https://www.toiletmap.org.uk/explorer"',
        );
        expect(html).not.toContain("noindex");
        expect(html).toContain("12,000");
        expect(html).toContain("toilets on the map");
        expect(html).toContain('href="/loos/0123456789abcdef01234567"');
        expect(html).toContain("Market Street");
        expect(html).toContain("Coverage by area");
        expect(html).toContain('href="/dataset"');
        for (const secret of ["secret removal note", "Secret Contributor", "secret note text"]) {
          expect(html).not.toContain(secret);
        }
        // Both calls carry the visitor's IP, for the API's rate limits.
        expect(upstream.map((request) => new URL(request.url).pathname).sort()).toEqual([
          "/api/loos/search",
          "/api/loos/statistics",
        ]);
        for (const request of upstream) {
          expect(request.headers.get("cf-connecting-ip")).toBe("203.0.113.7");
        }
      },
    );

    it.skipIf(!distExists)("keeps filtered views out of search results", async () => {
      const { res, html, upstream } = await render("/explorer?q=market&feature=radar", (url) =>
        json(url.pathname === "/api/loos/statistics" ? statistics : search),
      );
      expect(res.status).toBe(200);
      expect(html).toContain("noindex");
      const searchCall = upstream.find((request) => request.url.includes("/api/loos/search"));
      expect(new URL(searchCall?.url ?? "").searchParams.get("search")).toBe("market");
      expect(new URL(searchCall?.url ?? "").searchParams.get("radar")).toBe("true");
    });

    it.skipIf(!distExists)("still renders when the API is down", async () => {
      const { res, html } = await render("/explorer", () => new Response("", { status: 503 }));
      expect(res.status).toBe(200);
      expect(html).toContain("The figures aren't available right now");
      expect(html).toContain("Find toilets");
    });
  });

  /** GET a path from the built worker with the given ENVIRONMENT var. */
  const fetchBuilt = async (path: string, environment: string) => {
    const bindings = {
      ASSET: { fetch: async () => new Response("Not found", { status: 404 }) },
      ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
      PUBLIC_API_URL: "https://toiletmap-server.gbtoiletmap.workers.dev",
      ENVIRONMENT: environment,
    };
    Object.assign(workerEnv, bindings);
    const entry = (await import(/* @vite-ignore */ pathToFileURL(entryPath).href)) as {
      default: { fetch: (req: Request, env: unknown, ctx: unknown) => Promise<Response> };
    };
    return entry.default.fetch(new Request(`http://localhost:4321${path}`), bindings, {
      waitUntil: () => {
        /* noop */
      },
    });
  };

  it.skipIf(!distExists)(
    "the /dev/components kitchen sink is a 404 in production and renders in preview (needs dist/)",
    async () => {
      const production = await fetchBuilt("/dev/components", "production");
      expect(production.status).toBe(404);
      expect(await production.text()).not.toContain("Every component in");

      const preview = await fetchBuilt("/dev/components", "preview");
      expect(preview.status).toBe(200);
      const html = await preview.text();
      expect(html).toContain("Every component in");
      expect(html).toContain('<meta name="robots" content="noindex, nofollow">');
    },
  );

  it.skipIf(!distExists)(
    "an unknown path gets the site's own 404 page, with its header (needs dist/)",
    async () => {
      const response = await fetchBuilt("/no-such-page", "production");
      expect(response.status).toBe(404);
      const html = await response.text();
      expect(html).toContain("We can't find that page");
      expect(html).toContain("<title>Page not found – Toilet Map</title>");
      expect(html).toContain('href="/"');
      // Not Astro's development 404.
      expect(html).not.toContain("astro-logo");
    },
  );
});
