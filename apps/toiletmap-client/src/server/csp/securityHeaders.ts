/**
 * The client's security headers and Content Security Policy, in one place.
 *
 * Two routes deliver them (docs/security.md):
 * - pages and endpoints the worker renders get them from src/middleware.ts
 *   (applySecurityHeaders);
 * - static assets (prerendered pages such as /about and /posts, /cms, /_astro/*) never reach
 *   the worker, so the build writes the same headers into dist/client/_headers
 *   (src/integrations/securityHeaders.ts, via staticHeadersRules).
 *
 * Both allow the same inline scripts: the hashes of the scripts the site itself ships
 * (src/server/csp/inlineScripts.ts), never of whatever a response happens to contain.
 *
 * Worker-safe: no Node or Astro imports (the build integration and the e2e spec use it too).
 */

/**
 * Whether the CSPs are enforced (`Content-Security-Policy`) or only reported
 * (`Content-Security-Policy-Report-Only`). The site's is enforced (e2e/csp.spec.ts shows zero
 * violations); set it back to `false` and deploy to roll back. The CMS's stays report-only
 * until a clean signed-in Sveltia session. See docs/security.md ("Enforcement").
 */
export const SITE_CSP_ENFORCED = true;
export const CMS_CSP_ENFORCED = false;

export const CSP_HEADER = "Content-Security-Policy";
export const CSP_REPORT_ONLY_HEADER = "Content-Security-Policy-Report-Only";

/** Same-origin endpoint that logs CSP violation reports (src/pages/api/csp-report.ts). */
export const CSP_REPORT_PATH = "/api/csp-report";
/** Reporting API group name (the `Reporting-Endpoints` header and `report-to`). */
export const CSP_REPORT_GROUP = "csp";

/** Two years, as on toiletmap-server. No `preload`: that is a one-way commitment for the apex. */
export const HSTS_VALUE = "max-age=63072000; includeSubDomains";

/**
 * Geolocation is the map's "Find a toilet near me", for this origin only. Every other
 * powerful feature listed is off for the page and any frame. Only names every browser we
 * support recognises: an unknown one logs a console warning on every page load (Chromium
 * doesn't know `web-share`, so it is left out; the blog's Share button works without it, as
 * a top-level same-origin document is allowed by default). `fullscreen` is off too: allow it
 * for this origin if a post ever embeds a video player.
 */
export const PERMISSIONS_POLICY = [
  "accelerometer=()",
  "autoplay=()",
  "browsing-topics=()",
  "camera=()",
  "display-capture=()",
  "encrypted-media=()",
  "fullscreen=()",
  "geolocation=(self)",
  "gyroscope=()",
  "hid=()",
  "idle-detection=()",
  "magnetometer=()",
  "microphone=()",
  "midi=()",
  "payment=()",
  "picture-in-picture=()",
  "publickey-credentials-get=()",
  "screen-wake-lock=()",
  "serial=()",
  "usb=()",
  "xr-spatial-tracking=()",
].join(", ");

/** OpenStreetMap's tile server (the map and the add/edit location picker). */
export const OSM_TILE_ORIGIN = "https://tile.openstreetmap.org";
/**
 * Remote image hosts blog posts use: an author's GitHub avatar and a Wikimedia Commons photo.
 * src/contentImages.test.ts fails for a post or page image on any other host: copy it into
 * public/images/uploads (where the CMS keeps uploads) or add its host here.
 */
export const REMOTE_IMAGE_ORIGINS = [
  "https://avatars.githubusercontent.com",
  "https://upload.wikimedia.org",
] as const;
const GOOGLE_FONTS_CSS = "https://fonts.googleapis.com";
const GOOGLE_FONTS_FILES = "https://fonts.gstatic.com";

export interface SiteCspOptions {
  /** `'sha256-…'` sources for the site's own inline scripts (src/server/csp/inlineScripts.ts). */
  scriptHashes?: readonly string[];
  /** `astro dev`: also allow Vite's hot-reload WebSocket. */
  dev?: boolean;
  /** Add `upgrade-insecure-requests` (ignored, with a console warning, in report-only). */
  upgradeInsecureRequests?: boolean;
}

/**
 * The site's policy (every page except /cms).
 *
 * - script-src: this origin plus the hashes of the inline scripts the site ships (Astro's
 *   island loader and directive scripts, the blog's share-button script). No 'unsafe-inline'
 *   and no 'unsafe-eval'.
 * - style-src 'unsafe-inline': Leaflet, Preact and Astro set inline styles, and Vite injects
 *   <style> elements in dev. Deliberately no style hashes: a hash would switch
 *   'unsafe-inline' off.
 * - img-src: OSM tiles, data: (Leaflet's and the design system's inline images), blob: and
 *   the remote image hosts blog posts use (REMOTE_IMAGE_ORIGINS).
 * - connect-src 'self': the API proxy (/api/*, including /api/geocode and the legacy
 *   GraphQL /api?query=), Plausible's /api/event and the CMS status check are all
 *   same-origin. Auth0 sign-in is a top-level navigation, which CSP doesn't govern.
 * - frame-ancestors 'none' (with X-Frame-Options: DENY for older browsers).
 */
export function siteContentSecurityPolicy({
  scriptHashes = [],
  dev = false,
  upgradeInsecureRequests = false,
}: SiteCspOptions = {}): string {
  const directives = [
    "default-src 'self'",
    ["script-src 'self'", ...uniqueSorted(scriptHashes)].join(" "),
    `style-src 'self' 'unsafe-inline' ${GOOGLE_FONTS_CSS}`,
    ["img-src 'self' data: blob:", OSM_TILE_ORIGIN, ...REMOTE_IMAGE_ORIGINS].join(" "),
    `font-src 'self' data: ${GOOGLE_FONTS_FILES}`,
    dev ? "connect-src 'self' ws: wss:" : "connect-src 'self'",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(upgradeInsecureRequests ? ["upgrade-insecure-requests"] : []),
    `report-uri ${CSP_REPORT_PATH}`,
    `report-to ${CSP_REPORT_GROUP}`,
  ];
  return directives.join("; ");
}

/**
 * The Sveltia CMS version public/cms/cms-loader.js loads (pinned, with SRI). src/cms.test.ts
 * checks the two agree: upgrade both together, and check SVELTIA_MODULE_SOURCES and
 * SVELTIA_FONT_SOURCE against the new build (docs/cms.md, "Upgrading Sveltia CMS").
 */
export const SVELTIA_CMS_VERSION = "0.258.1";
/**
 * Scripts may come only from that exact package version on unpkg, not from all of unpkg
 * (where anyone can publish a package). Exact-version URLs don't redirect, so the path
 * match holds. Sveltia loads its own chunks from here too.
 */
export const SVELTIA_SCRIPT_SOURCE = `https://unpkg.com/@sveltia/cms@${SVELTIA_CMS_VERSION}/`;
/**
 * Modules Sveltia imports from unpkg at run time, at the exact versions its build pins (read
 * from sveltia-cms.js 0.258.1, not guessed). Only the ones our config can reach:
 * - Shiki, for code blocks in the Markdown editor: the engine (from @sveltia/ui), and its
 *   language and theme files;
 * - exifr, which reads an uploaded image's metadata;
 * - Day.js locales, loaded for the editor's language (en-GB, for one).
 * Left out on purpose: the map widget (leaflet, terra-draw), image transformations (HEIC,
 * WebP encoding, SVG optimising: they also need 'wasm-unsafe-eval'), PDF thumbnails (pdfjs),
 * translation (turndown) and custom JS widgets (immutable). We use none of them; add the
 * package's exact-version path here if config.yml ever does.
 */
export const SVELTIA_MODULE_SOURCES = [
  "https://unpkg.com/@sveltia/ui@0.89.0/dist/shiki-engine.js",
  "https://unpkg.com/@shikijs/langs@4.6.0/dist/",
  "https://unpkg.com/@shikijs/themes@4.6.0/dist/",
  "https://unpkg.com/exifr@7.1.3/dist/lite.esm.mjs",
  "https://unpkg.com/dayjs@1.11.23/esm/",
] as const;
/** Sveltia's UI and icon fonts (Source Sans 3, Noto Mono, Material Symbols) via Fontsource. */
export const SVELTIA_FONT_SOURCE = "https://cdn.jsdelivr.net/fontsource/fonts/";
/**
 * Fetching from the CDN (never running what it returns: no 'unsafe-eval'): the editor's
 * translations and Sveltia's update check.
 */
const SVELTIA_CDN = "https://unpkg.com";

/**
 * /cms (Sveltia CMS), from what the pinned build's code loads with a GitHub backend:
 * - script-src: the pinned package (and its chunks) plus SVELTIA_MODULE_SOURCES;
 * - font-src: Fontsource on jsDelivr (without it the icons show as words, like "edit");
 * - connect-src: the GitHub API, GitHub's status page and unpkg (translations, update
 *   check); file contents come through the API, never raw.githubusercontent.com;
 * - img-src: blob: and data: (Sveltia previews repository images as blob: URLs) and the
 *   remote hosts posts use (REMOTE_IMAGE_ORIGINS, which covers the editor's GitHub avatar);
 * - manifest-src blob: (Sveltia builds its web app manifest as a blob: URL);
 * - worker-src blob: and frame-src blob: for Sveltia's own workers and previews.
 * Its "Sign in with GitHub" popup opens /api/cms-oauth/auth on this origin, which CSP doesn't
 * govern (see also COOP below).
 */
export function cmsContentSecurityPolicy(): string {
  return [
    "default-src 'self'",
    ["script-src 'self'", SVELTIA_SCRIPT_SOURCE, ...SVELTIA_MODULE_SOURCES].join(" "),
    "style-src 'self' 'unsafe-inline'",
    ["img-src 'self' data: blob:", ...REMOTE_IMAGE_ORIGINS].join(" "),
    "media-src 'self' blob:",
    `font-src 'self' data: ${SVELTIA_FONT_SOURCE}`,
    `connect-src 'self' blob: data: ${SVELTIA_CDN} https://api.github.com https://www.githubstatus.com`,
    "manifest-src 'self' blob:",
    "frame-src 'self' blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    `report-uri ${CSP_REPORT_PATH}`,
    `report-to ${CSP_REPORT_GROUP}`,
  ].join("; ");
}

/** /cms and everything under it. */
export function isCmsPath(pathname: string): boolean {
  return pathname === "/cms" || pathname.startsWith("/cms/");
}

/** The CMS's GitHub sign-in popup (src/pages/api/cms-oauth/*). */
function isCmsOAuthPath(pathname: string): boolean {
  return pathname.startsWith("/api/cms-oauth/");
}

/**
 * Cross-Origin-Opener-Policy for a path: `same-origin` everywhere, except
 * - /cms: `same-origin-allow-popups`, so the GitHub sign-in popup keeps `window.opener`;
 * - /api/cms-oauth/*: none, because a popup with `same-origin` would be cut off from the
 *   /cms window it reports back to.
 */
export function crossOriginOpenerPolicy(pathname: string): string | null {
  if (isCmsOAuthPath(pathname)) return null;
  if (isCmsPath(pathname)) return "same-origin-allow-popups";
  return "same-origin";
}

export interface SecurityHeaderOptions {
  pathname: string;
  /** HSTS is only sent by production over HTTPS. */
  production: boolean;
  https: boolean;
}

/** Every header except the CSP, for one response. */
export function baseSecurityHeaders({
  pathname,
  production,
  https,
}: SecurityHeaderOptions): Record<string, string> {
  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": PERMISSIONS_POLICY,
    "X-Frame-Options": "DENY",
    "Reporting-Endpoints": `${CSP_REPORT_GROUP}="${CSP_REPORT_PATH}"`,
  };
  const coop = crossOriginOpenerPolicy(pathname);
  if (coop) headers["Cross-Origin-Opener-Policy"] = coop;
  if (production && https) headers["Strict-Transport-Security"] = HSTS_VALUE;
  return headers;
}

/** `[header name, policy]` for a path: the CMS's own policy under /cms, the site's elsewhere. */
export function contentSecurityPolicyFor(
  pathname: string,
  site: SiteCspOptions,
): [name: string, value: string] {
  if (isCmsPath(pathname)) {
    return [CMS_CSP_ENFORCED ? CSP_HEADER : CSP_REPORT_ONLY_HEADER, cmsContentSecurityPolicy()];
  }
  return [
    SITE_CSP_ENFORCED ? CSP_HEADER : CSP_REPORT_ONLY_HEADER,
    siteContentSecurityPolicy({
      ...site,
      // Meaningless (and a console warning) in a report-only policy.
      upgradeInsecureRequests: SITE_CSP_ENFORCED && site.upgradeInsecureRequests,
    }),
  ];
}

/**
 * Script types a browser runs (and so checks against script-src). JSON-LD and other data
 * blocks are not scripts. Import maps and speculation rules are checked like scripts.
 */
const EXECUTABLE_SCRIPT_TYPES = new Set([
  "",
  "module",
  "text/javascript",
  "application/javascript",
  "application/ecmascript",
  "text/ecmascript",
  "importmap",
  "speculationrules",
]);

/**
 * A script element. The start tag is `<script` then a non-word character, up to the first `>`.
 * The text ends, as in the HTML parser, at the first `</script` followed by whitespace, `/` or
 * `>`; that end tag runs to the next `>` (or the end of the page).
 */
const SCRIPT_ELEMENT = /<script\b([^>]*)>([\s\S]*?)<\/script(?=[\t\n\f\r />])[^>]*>?/gi;

/**
 * One attribute in a start tag, read as the HTML tokenizer reads it: a quote opens a value
 * only straight after `=`. The third or fifth group is "" when that quote isn't closed.
 */
const ATTRIBUTE =
  /[\t\n\f\r /]*([^\t\n\f\r />][^\t\n\f\r />=]*)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)("?)|'([^']*)('?)|([^\t\n\f\r >]*)))?/gy;

/**
 * A start tag's attributes by lower-case name (the first of a name wins, as in the parser), or
 * null when a quoted value is still open at the tag's first `>`: the parser would read on, so
 * the tag can't be read here.
 */
function startTagAttributes(tag: string): Map<string, string> | null {
  const attributes = new Map<string, string>();
  for (const [, name, double, doubleEnd, single, singleEnd, unquoted] of tag.matchAll(ATTRIBUTE)) {
    if (doubleEnd === "" || singleEnd === "") return null;
    const key = name.toLowerCase();
    if (!attributes.has(key)) attributes.set(key, double ?? single ?? unquoted ?? "");
  }
  return attributes;
}

/**
 * The text of each inline script in `html` that a browser would run, for the build's check
 * that prerendered pages carry only known scripts (src/integrations/securityHeaders.ts). It is
 * not a full HTML parser. Where it can't tell, it reports: a `>` inside a quoted attribute
 * value, or a tag it can't read, gives text the check doesn't know, which fails the build.
 * A script with a `src` attribute, or with a `type` that isn't JavaScript, a module, an import
 * map or speculation rules, is left out.
 */
export function inlineScripts(html: string): string[] {
  const scripts: string[] = [];
  for (const [, tag = "", content = ""] of html.matchAll(SCRIPT_ELEMENT)) {
    const attributes = startTagAttributes(tag);
    if (attributes?.has("src")) continue;
    const type = (attributes?.get("type") ?? "").trim().toLowerCase();
    if (attributes && !EXECUTABLE_SCRIPT_TYPES.has(type)) continue;
    scripts.push(content);
  }
  return scripts;
}

/** `'sha256-…'` source expression for one script's text, as browsers hash it. */
export async function scriptHash(script: string): Promise<string> {
  // The HTML parser turns CRLF and lone CR into LF before the script text exists.
  const text = script.replace(/\r\n?/g, "\n");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  let binary = "";
  for (const byte of new Uint8Array(digest)) binary += String.fromCharCode(byte);
  return `'sha256-${btoa(binary)}'`;
}

/** Hashes of every inline script in `html` (deduplicated, sorted). For build checks only. */
export async function inlineScriptHashes(html: string): Promise<string[]> {
  return uniqueSorted(await Promise.all(inlineScripts(html).map(scriptHash)));
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

export interface ApplyOptions {
  url: URL;
  /**
   * `'sha256-…'` sources script-src allows: the site's own inline scripts
   * (knownInlineScriptHashes in src/server/csp/inlineScripts.ts). Never hashes of the response.
   */
  scriptHashes: readonly string[];
  /** The worker's ENVIRONMENT var. */
  environment: string | null | undefined;
  /** `astro dev`. */
  dev: boolean;
}

/** HSTS only from the production worker (never `astro dev`, preview or anything unknown). */
export function isProduction(environment: string | null | undefined, dev: boolean): boolean {
  return !dev && (environment ?? "").trim().toLowerCase() === "production";
}

/**
 * `response` with the security headers added (src/middleware.ts). The body is passed through
 * unread: the policy allows the site's known inline scripts, whatever the page contains.
 * Headers a route set itself win: the CMS OAuth popup pages send their own nonce-based CSP,
 * so a response that already has a CSP keeps it.
 */
export function applySecurityHeaders(
  response: Response,
  { url, scriptHashes, environment, dev }: ApplyOptions,
): Response {
  // Informational responses (a WebSocket upgrade) can't be rebuilt, and carry no document.
  if (response.status < 200) return response;
  const production = isProduction(environment, dev);
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(
    baseSecurityHeaders({ pathname: url.pathname, production, https: url.protocol === "https:" }),
  )) {
    if (!headers.has(name)) headers.set(name, value);
  }

  const hasOwnCsp = headers.has(CSP_HEADER) || headers.has(CSP_REPORT_ONLY_HEADER);
  if (!hasOwnCsp) {
    const [name, value] = contentSecurityPolicyFor(url.pathname, {
      scriptHashes,
      dev,
      upgradeInsecureRequests: production,
    });
    headers.set(name, value);
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
