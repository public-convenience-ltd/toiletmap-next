/**
 * The hand-rolled sitemap (/sitemap.xml): the fixed pages, the content collections and every
 * active toilet.
 *
 * Toilets come from the API's compressed dump (`GET /api/loos/dump`: active, located toilets
 * only), so removed toilets are never listed. Nothing in this module may be imported by
 * browser islands.
 */

import { type PageLike, type PostLike, pagePath, postPath, publishedPosts } from "../utils/content";
import { DEVELOPERS_PATH } from "../utils/developerApi";
import { DATASET_REFERENCE_PATH } from "../utils/legacyRedirects";
import { absoluteUrl } from "../utils/seo";
import { BLOG_PATH } from "../utils/siteNav";
import { escapeXml, XML_DECLARATION } from "../utils/xml";
import { type ApiEnv, fetchApi, visitorIpHeaders } from "./proxy";

/** The most URLs the sitemap protocol allows in one file. */
const SITEMAP_URL_LIMIT = 50_000;

/**
 * Pages that are always there (content pages come from the `pages` collection). `/dataset`
 * is the open dataset page (src/pages/dataset.astro); its downloads under `/dataset/*` are
 * files, not pages, so they are not listed, but its reference (`/dataset/reference`) is.
 * `/explorer` is the dataset in numbers
 * (src/pages/explorer/index.astro); its filtered views are noindex, so only it is listed.
 * `/developers` introduces the API (src/pages/developers.astro).
 */
const STATIC_SITEMAP_PATHS = [
  "/",
  BLOG_PATH,
  "/dataset",
  DATASET_REFERENCE_PATH,
  "/explorer",
  DEVELOPERS_PATH,
] as const;

/** An hour fresh, then served stale for a day while it refreshes. */
export const SITEMAP_CACHE_CONTROL = "public, max-age=3600, stale-while-revalidate=86400";

export interface SitemapEntry {
  /** Absolute URL. */
  loc: string;
  lastmod?: Date | string | null;
}

const lastmodText = (value: Date | string | null | undefined): string | null => {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

const urlElement = ({ loc, lastmod }: SitemapEntry) => {
  const mod = lastmodText(lastmod);
  return `<url><loc>${escapeXml(loc)}</loc>${mod ? `<lastmod>${mod}</lastmod>` : ""}</url>`;
};

/** The `<urlset>` document. Past `limit` URLs it warns and leaves out the last ones (toilets). */
export function buildUrlset(entries: readonly SitemapEntry[], limit = SITEMAP_URL_LIMIT): string {
  if (entries.length > limit) {
    console.warn(`Sitemap: ${entries.length} URLs, only the first ${limit} are listed`);
  }
  return [
    XML_DECLARATION,
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries.slice(0, limit).map(urlElement),
    "</urlset>",
    "",
  ].join("\n");
}

/** Toilet ids from a `/api/loos/dump` body (`{ data: [id, geohash, mask][] }`). */
export function idsFromDump(body: unknown): string[] {
  const data = (body as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new Error("Unexpected /api/loos/dump body");
  const ids: string[] = [];
  for (const row of data) {
    const id = Array.isArray(row) ? row[0] : (row as { id?: unknown } | null)?.id;
    if (typeof id === "string" && id) ids.push(id);
  }
  return ids;
}

export interface SitemapSources {
  site: URL | string | undefined | null;
  pages: readonly PageLike[];
  posts: readonly PostLike[];
  looIds: readonly string[];
}

/** Every URL in the sitemap, in a stable order: fixed pages, pages, posts, toilets. */
export function sitemapEntries({ site, pages, posts, looIds }: SitemapSources): SitemapEntry[] {
  const seen = new Set<string>();
  const entries: SitemapEntry[] = [];
  const add = (path: string, lastmod?: Date) => {
    const loc = absoluteUrl(path, site);
    if (seen.has(loc)) return;
    seen.add(loc);
    entries.push({ loc, lastmod });
  };
  for (const path of STATIC_SITEMAP_PATHS) add(path);
  for (const page of [...pages].sort((a, b) => a.id.localeCompare(b.id))) add(pagePath(page.id));
  for (const post of publishedPosts(posts)) add(postPath(post.id), post.data.date);
  for (const id of looIds) add(`/loos/${encodeURIComponent(id)}`);
  return entries;
}

/** The active toilets' ids, from the API (service binding or PUBLIC_API_URL). */
export async function fetchActiveLooIds(
  env: ApiEnv,
  url: URL,
  clientIp: string | null,
): Promise<string[]> {
  const res = await fetchApi(env, url, "/api/loos/dump", {
    headers: { accept: "application/json", ...visitorIpHeaders(clientIp) },
  });
  if (!res.ok) throw new Error(`/api/loos/dump answered HTTP ${res.status}`);
  return idsFromDump(await res.json());
}

/** The Response for the sitemap's XML (503 with Retry-After when the API is down). */
export function sitemapResponse(xml: string | null): Response {
  if (xml === null) {
    return new Response("The sitemap is temporarily unavailable.", {
      status: 503,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
        "retry-after": "600",
      },
    });
  }
  return new Response(xml, {
    status: 200,
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "cache-control": SITEMAP_CACHE_CONTROL,
      "x-content-type-options": "nosniff",
    },
  });
}
