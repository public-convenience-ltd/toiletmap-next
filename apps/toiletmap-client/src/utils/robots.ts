/**
 * /robots.txt. Production lets crawlers in except for the CMS, sign-in, the API proxy,
 * developer pages (`/dev/`, with the slash, so `/developers` stays open), each toilet's edit and
 * report forms and the explorer's filtered views, and points at the sitemap. Preview and
 * development deployments (the worker's ENVIRONMENT) turn every crawler away; their pages
 * also carry a noindex robots meta tag (BaseLayout). For prerendered pages that tag is decided
 * at build time, which is why previews are built with `build:preview` (deploy-preview.yml).
 */
import { absoluteUrl, isIndexableEnvironment } from "./seo";

/**
 * Paths crawlers should not fetch (robots.txt patterns: `*` matches any run of characters).
 *
 * A crawler that may not fetch a page never sees its `noindex`, so a linked URL here can still
 * be listed bare (no title or text). That is the price of not crawling, worth paying only where
 * there are many URLs. `/loos/add` is one cheap page linked from every header, so it is left
 * out of this list: crawlers fetch it and its `noindex` keeps it out of results.
 */
export const DISALLOWED_PATHS = [
  "/cms",
  "/auth",
  "/api",
  "/dev/",
  // One of each per toilet (thousands), and each asks the API for the toilet.
  "/loos/*/edit",
  "/loos/*/remove",
  // Every filter, order, page and area of /explorer is a link, and each runs a search on
  // the database. Crawlers get the plain /explorer only.
  "/explorer?",
] as const;

export const ROBOTS_CACHE_CONTROL = "public, max-age=3600";

export function robotsTxt({
  environment,
  site,
}: {
  environment: string | null | undefined;
  site: URL | string | undefined | null;
}): string {
  if (!isIndexableEnvironment(environment)) {
    return [
      "# Not the production site: not for search engines.",
      "User-agent: *",
      "Disallow: /",
      "",
    ].join("\n");
  }
  return [
    "User-agent: *",
    ...DISALLOWED_PATHS.map((path) => `Disallow: ${path}`),
    "",
    `Sitemap: ${absoluteUrl("/sitemap.xml", site)}`,
    "",
  ].join("\n");
}
