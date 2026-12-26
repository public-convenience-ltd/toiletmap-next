// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { escapeXml } from "../utils/xml";
import {
  buildUrlset,
  fetchActiveLooIds,
  idsFromDump,
  SITEMAP_CACHE_CONTROL,
  sitemapEntries,
  sitemapResponse,
} from "./sitemap";

const SITE = "https://www.toiletmap.org.uk";

const post = (id: string, date: string, draft = false) => ({
  id,
  data: { title: id, date: new Date(date), draft },
});

describe("escapeXml", () => {
  it("escapes markup and quotes and drops characters XML forbids", () => {
    expect(escapeXml(`a & b < c > "d" 'e'`)).toBe(
      "a &amp; b &lt; c &gt; &quot;d&quot; &apos;e&apos;",
    );
    expect(escapeXml("bell\u0007tab\tok")).toBe("belltab\tok");
  });
});

describe("sitemapEntries", () => {
  it("lists the fixed pages, content pages, published posts and toilets, once each", () => {
    const entries = sitemapEntries({
      site: SITE,
      pages: [
        { id: "privacy", data: { title: "Privacy" } },
        { id: "about", data: { title: "About" } },
        { id: "app/privacy", data: { title: "App privacy" } },
      ],
      posts: [
        post("older", "2024-01-01"),
        post("draft", "2026-01-01", true),
        post("newer", "2025-06-01"),
      ],
      looIds: ["aaaaaaaaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbbbbbbbbbb", "aaaaaaaaaaaaaaaaaaaaaaaa"],
    });
    expect(entries.map((entry) => entry.loc)).toEqual([
      `${SITE}/`,
      `${SITE}/posts`,
      `${SITE}/dataset`,
      `${SITE}/dataset/reference`,
      `${SITE}/explorer`,
      `${SITE}/developers`,
      `${SITE}/about`,
      `${SITE}/app/privacy`,
      `${SITE}/privacy`,
      `${SITE}/posts/newer`,
      `${SITE}/posts/older`,
      `${SITE}/loos/aaaaaaaaaaaaaaaaaaaaaaaa`,
      `${SITE}/loos/bbbbbbbbbbbbbbbbbbbbbbbb`,
    ]);
    expect(entries.find((entry) => entry.loc.endsWith("/posts/newer"))?.lastmod).toEqual(
      new Date("2025-06-01"),
    );
  });

  it("escapes URLs in the XML", () => {
    const xml = buildUrlset(
      sitemapEntries({
        site: SITE,
        pages: [{ id: "a&b <c>", data: { title: "x" } }],
        posts: [],
        looIds: [],
      }),
    );
    expect(xml).toContain(`<loc>${SITE}/a%26b%20%3Cc%3E</loc>`);
    expect(xml).not.toMatch(/<loc>[^<]*&(?!amp;|lt;|gt;|quot;|apos;)/);
  });
});

describe("buildUrlset", () => {
  it("is a well-formed sitemap with dates as YYYY-MM-DD", () => {
    const xml = buildUrlset([
      { loc: `${SITE}/?a=1&b=2` },
      { loc: `${SITE}/posts/x`, lastmod: new Date("2025-06-01T10:00:00Z") },
    ]);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain(`<url><loc>${SITE}/?a=1&amp;b=2</loc></url>`);
    expect(xml).toContain("<lastmod>2025-06-01</lastmod>");
    expect(xml.trim().endsWith("</urlset>")).toBe(true);
  });

  it("past the limit, warns once and lists the first URLs only", () => {
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);
    const entries = Array.from({ length: 5 }, (_, i) => ({ loc: `${SITE}/loos/${i}` }));

    expect(buildUrlset(entries, 5).match(/<url>/g)).toHaveLength(5);
    expect(warn).not.toHaveBeenCalled();

    const xml = buildUrlset(entries, 2);
    expect(xml).toBe(buildUrlset(entries.slice(0, 2)));
    expect(warn).toHaveBeenCalledExactlyOnceWith("Sitemap: 5 URLs, only the first 2 are listed");
    warn.mockRestore();
  });
});

describe("idsFromDump / fetchActiveLooIds", () => {
  it("reads ids from the compressed dump tuples", () => {
    expect(
      idsFromDump({ data: [["a", "gcpv", 3], ["b", "gcpu", 0], [null], []], count: 4 }),
    ).toEqual(["a", "b"]);
  });

  it("rejects a body that isn't a dump", () => {
    expect(() => idsFromDump({ message: "error" })).toThrow();
  });

  it("asks the API for /api/loos/dump and fails loudly on an error", async () => {
    const seen: string[] = [];
    const env = {
      PUBLIC_API_URL: "https://api.example.test",
      API: {
        fetch: (request: Request) => {
          seen.push(new URL(request.url).pathname);
          return Promise.resolve(
            new Response(JSON.stringify({ data: [["x", "g", 0]] }), { status: 200 }),
          );
        },
      },
    };
    expect(await fetchActiveLooIds(env, new URL(`${SITE}/sitemap.xml`), null)).toEqual(["x"]);
    expect(seen).toEqual(["/api/loos/dump"]);

    const down = {
      ...env,
      API: { fetch: () => Promise.resolve(new Response("no", { status: 500 })) },
    };
    await expect(fetchActiveLooIds(down, new URL(`${SITE}/sitemap.xml`), null)).rejects.toThrow(
      "500",
    );
  });

  it("sends the caller's IP, so each has their own rate limit", async () => {
    const seen: Headers[] = [];
    const env = {
      PUBLIC_API_URL: "https://api.example.test",
      API: {
        fetch: (request: Request) => {
          seen.push(request.headers);
          return Promise.resolve(Response.json({ data: [] }));
        },
      },
    };
    await fetchActiveLooIds(env, new URL(`${SITE}/sitemap.xml`), "203.0.113.7");
    await fetchActiveLooIds(env, new URL(`${SITE}/sitemap.xml`), null);
    expect(seen.map((headers) => headers.get("cf-connecting-ip"))).toEqual(["203.0.113.7", null]);
    expect(seen.map((headers) => headers.get("x-forwarded-for"))).toEqual(["203.0.113.7", null]);
  });
});

describe("sitemapResponse", () => {
  it("serves XML with cache headers", async () => {
    const response = sitemapResponse("<urlset/>");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe(SITEMAP_CACHE_CONTROL);
    expect(await response.text()).toBe("<urlset/>");
  });

  it("is a 503 to retry later, never cached, when the API is down", () => {
    const response = sitemapResponse(null);
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("600");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
