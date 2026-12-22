// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { parseFrontmatter } from "astro/markdown";
import { describe, expect, it } from "vitest";
import { DIST_CLIENT, hasBuild } from "./test/builtWorker.testutil";
import {
  APP_PRIVACY_PATH,
  APP_STORE_URL,
  APPLE_ITUNES_APP_META,
  GOOGLE_PLAY_URL,
} from "./utils/appStores";
import { pagePath, postImage, postPath } from "./utils/content";
import { pageSchema, postSchema } from "./utils/contentSchemas";
import {
  API_BASE_URL,
  API_DOCS_URL,
  API_LIMITS,
  curlCommand,
  DEVELOPERS_PATH,
  ISSUES_URL,
  OPENAPI_URL,
  STABLE_OPERATIONS,
} from "./utils/developerApi";

/**
 * The prerendered content pages and posts in the built site (dist/client): every page and
 * post rendered at its URL (legacy slugs included), with its heading, title and canonical,
 * no signed-in state baked in, and no broken links in the page body.
 *
 * Like render.test.ts this needs `astro build` output: without it, or with a build from before
 * these pages, it is skipped locally and fails in CI (src/test/builtWorker.testutil.ts).
 */
const root = resolve(import.meta.dirname, "..");
const client = DIST_CLIENT;
const built = hasBuild({ files: ["posts.html", "app/privacy.html"] });
const SITE = "https://www.toiletmap.org.uk";

function entries(collection: "posts" | "pages") {
  const dir = join(root, "src/content", collection);
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((name) => {
      const path = join(d, name);
      if (statSync(path).isDirectory()) return walk(path);
      return name.endsWith(".md") ? [path] : [];
    });
  return walk(dir).map((file) => {
    const { frontmatter, content } = parseFrontmatter(readFileSync(file, "utf8"));
    const id = relative(dir, file).replace(/\.md$/, "").split(sep).join("/");
    return { id, frontmatter, body: content };
  });
}

const pages = entries("pages").map((entry) => ({
  ...entry,
  data: pageSchema.parse(entry.frontmatter),
}));
const posts = entries("posts")
  .map((entry) => ({ ...entry, data: postSchema.parse(entry.frontmatter) }))
  .filter((post) => !post.data.draft);

/** The built HTML for a URL path (build.format "file": /about → about.html). */
const html = (path: string) =>
  readFileSync(join(client, `${path === "/" ? "index" : path.slice(1)}.html`), "utf8");

/** Undoes Astro's escaping. `&amp;` goes last, so `&amp;lt;` stays the text `&lt;`. */
const decode = (text: string) =>
  text
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** Server-rendered routes a content page may link to (not files in dist/client). */
const SERVER_ROUTES = [
  /^\/$/,
  /^\/contact$/,
  /^\/dataset$/,
  /^\/explorer$/,
  /^\/loos\/add$/,
  /^\/loos\/[0-9a-f]{24}$/,
];

function linkResolves(href: string): boolean {
  const path = decodeURIComponent(href.split(/[?#]/)[0]);
  if (SERVER_ROUTES.some((route) => route.test(path))) return true;
  for (const candidate of [path, `${path}.html`]) {
    const file = join(client, candidate);
    if (file.startsWith(client) && existsSync(file) && statSync(file).isFile()) return true;
  }
  return false;
}

/** Site-relative links and images inside <main> (the header and footer are tested elsewhere). */
function mainLinks(page: string): string[] {
  const main = page.match(/<main\b[\s\S]*<\/main>/)?.[0] ?? "";
  return [...main.matchAll(/\b(?:href|src)="(\/(?!\/)[^"]*)"/g)].map((match) => decode(match[1]));
}

function expectStaticShell(page: string) {
  // Prerendered for everyone: the header works out the sign-in state in the browser.
  expect(page).not.toContain("Sign out");
  expect(page).not.toMatch(/isAuthenticated[^,}]*true/);
}

describe.skipIf(!built)("built content pages (dist/client)", () => {
  // /contact is rendered by the worker, with the message form (src/contact.render.test.ts).
  const prerendered = pages.filter((page) => page.id !== "contact");
  it.each(prerendered.map((page) => [pagePath(page.id), page] as const))(
    "%s renders",
    (path, page) => {
      const out = html(path);
      expect(decode(out)).toContain(`<title>${page.data.title} – Toilet Map</title>`);
      expect(decode(out)).toMatch(
        new RegExp(
          `<h1[^>]*>${(page.data.heading ?? page.data.title).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</h1>`,
        ),
      );
      expect(out).toContain(`<link rel="canonical" href="${SITE}${path}">`);
      expect(out).toContain('class="prose"');
      expectStaticShell(out);
      expect(mainLinks(out).filter((href) => !linkResolves(href))).toEqual([]);
    },
  );

  it("serves the app privacy policy at exactly /app/privacy", () => {
    expect(existsSync(join(client, "app/privacy.html"))).toBe(true);
    expect(existsSync(join(client, "app/privacy/index.html"))).toBe(false);
    expect(html("/app/privacy")).toContain("ACCESS_FINE_LOCATION / ACCESS_COARSE_LOCATION");
  });

  it("/app links to both app stores, the privacy policy and shows the screenshots", () => {
    const out = html("/app");
    const main = out.match(/<main\b[\s\S]*<\/main>/)?.[0] ?? "";
    expect(main).toContain(`href="${APP_STORE_URL}"`);
    expect(main).toContain(`href="${GOOGLE_PLAY_URL}"`);
    expect(main).toContain(`href="${APP_PRIVACY_PATH}"`);
    // The intro is the CMS-editable Markdown (src/content/pages/app.md).
    expect(main).toMatch(/<div class="prose"[^>]*>\s*<p>Find a public toilet near you/);
    for (const shot of ["map", "list", "details", "filters"]) {
      expect(main).toContain(`src="/images/app/${shot}.jpg"`);
    }
    // The hero shows the map, so the screenshot row doesn't repeat it.
    expect(main.match(/src="\/images\/app\/map\.jpg"/g)).toHaveLength(1);
    expect(out).toContain(`<meta name="apple-itunes-app" content="${APPLE_ITUNES_APP_META}">`);
    expect(out).toContain(`<meta property="og:image" content="${SITE}/images/app/og.jpg">`);
    expect(out).toContain('"@type":"MobileApplication"');
    // Built by src/pages/app.astro, not the generic text page (ContentLayout).
    expect(main).toContain('class="app-hero');
    expect(main).not.toContain("content-page");
  });

  it("puts the App Store banner on /app only", () => {
    for (const path of ["/about", "/app/privacy"]) {
      expect(html(path), path).not.toContain('name="apple-itunes-app"');
    }
  });

  it.each(posts.map((post) => [postPath(post.id), post] as const))("%s renders", (path, post) => {
    const out = html(path);
    const text = decode(out);
    expect(text).toContain(`<title>${post.data.title} – Toilet Map</title>`);
    expect(text).toContain(`>${post.data.title}</h1>`);
    expect(out).toContain(`<link rel="canonical" href="${SITE}${path}">`);
    expect(out).toContain(`<time datetime="${post.data.date.toISOString()}"`);
    expect(out).toContain('"@type":"BlogPosting"');
    expect(out).toContain('<meta property="og:type" content="article">');
    // Its own picture on a large card, or the logo on a small one.
    const image = postImage(post);
    const imageUrl = new URL(image?.src ?? "/apple-touch-icon.png", SITE).href;
    expect(text).toContain(`<meta property="og:image" content="${imageUrl}">`);
    expect(out).toContain(
      `<meta name="twitter:card" content="${image ? "summary_large_image" : "summary"}">`,
    );
    for (const author of post.data.authors ?? []) expect(text).toContain(author.name);
    expectStaticShell(out);
    expect(mainLinks(out).filter((href) => !linkResolves(href))).toEqual([]);
  });

  it.skipIf(!hasBuild({ files: ["developers.html"] }))(
    "/developers introduces the API: every stable operation with a curl call, keyboard-scrollable code, no inline style or script",
    () => {
      const out = html(DEVELOPERS_PATH);
      const text = decode(out);
      const main = out.match(/<main\b[\s\S]*<\/main>/)?.[0] ?? "";
      expect(text).toContain("<title>Developers – Toilet Map</title>");
      expect(main.match(/<h1\b/g)).toHaveLength(1);
      expect(main).toMatch(/<h1[^>]*>Toilet Map API<\/h1>/);
      expect(out).toContain(`<link rel="canonical" href="${SITE}${DEVELOPERS_PATH}">`);
      expectStaticShell(out);
      expect(mainLinks(out).filter((href) => !linkResolves(href))).toEqual([]);

      // The address appears once as text: everything else is built from the same constant.
      expect(decode(main).split(`>${API_BASE_URL}<`)).toHaveLength(2);
      for (const href of [API_DOCS_URL, OPENAPI_URL, ISSUES_URL, "/dataset", "/dataset#licence"]) {
        expect(main, href).toContain(`href="${href}"`);
      }
      for (const operation of STABLE_OPERATIONS) {
        expect(main).toContain(`data-operation="${operation.method} ${operation.path}"`);
        expect(decode(main)).toContain(curlCommand(operation));
      }

      // The rate limits are real numbers, in the Fair use section.
      const section = (id: string) =>
        main.match(new RegExp(`<section[^>]*aria-labelledby="${id}"[\\s\\S]*?</section>`))?.[0] ??
        "";
      const fairUse = decode(section("fair-use")).replace(/\s+/g, " ");
      expect(fairUse).toContain(`All requests: ${API_LIMITS.readRequestsPerMinute} a minute.`);
      expect(fairUse).toContain(`Heavy requests: ${API_LIMITS.heavyRequestsPerMinute} a minute.`);
      // Plain about writes: at the top of the page and in the stability list.
      // The sentence has no markup inside it, so it is found without stripping tags.
      expect(decode(main).replace(/\s+/g, " ")).toContain(
        "You cannot add or change toilets through the API.",
      );
      expect(main).toContain('href="/loos/add"');
      expect(section("changes")).toMatch(/<h2 id="changes"[^>]*>Stability and changes<\/h2>/);
      expect(decode(section("changes")).replace(/\s+/g, " ")).toContain(
        "including adding and editing toilets",
      );

      // Code samples scroll sideways in Prose's <pre> and can be reached by keyboard.
      const pres = [...main.matchAll(/<pre\b[^>]*>/g)].map((match) => match[0]);
      expect(pres.length).toBe(STABLE_OPERATIONS.length + 1);
      for (const pre of pres) expect(pre).toMatch(/\btabindex="0"/);
      // Astro drops the line break before a tag: each needs a {" "} to keep its space.
      expect(main).not.toMatch(/[\w,.:;]<(?:code|a|strong)\b/);
      expect(main).not.toMatch(/<\/(?:code|a|strong)>[\w(]/);
      // The site's CSP: no inline style attributes or scripts.
      expect(main).not.toMatch(/\sstyle="/);
      expect(main).not.toMatch(/<script\b/);
      // Linked from the footer on every page.
      expect(out).toMatch(/<footer[\s\S]*href="\/developers"[\s\S]*<\/footer>/);
    },
  );

  it("keeps the legacy post URLs", () => {
    for (const slug of [
      "did-you-know-the-toilet-map-has-an-app",
      "gender-neutral-toilets-on-the-toilet-map",
      "loos-in-the-news",
      "our-2024-toilet-roll-of-honour",
    ]) {
      expect(existsSync(join(client, `posts/${slug}.html`)), slug).toBe(true);
    }
  });

  it("renders the roll of honour's tables and footnotes", () => {
    const out = html("/posts/our-2024-toilet-roll-of-honour");
    expect(out.match(/<table>/g)?.length).toBeGreaterThanOrEqual(3);
    expect(out).toContain('href="/loos/9c87f46cef7571c34d4a9f6a"');
    expect(out).toMatch(/data-footnotes|class="footnotes"/);
  });

  it('gives post bodies Prose\'s rhythm: the Markdown sits in <article class="prose">', () => {
    for (const post of posts) {
      expect(html(postPath(post.id)), post.id).toMatch(/<article class="post prose\b/);
    }
  });

  it("hides GFM's 'Footnotes' label: the stylesheet defines the .sr-only it uses", () => {
    expect(html("/posts/our-2024-toilet-roll-of-honour")).toMatch(/<h2 class="sr-only"/);
    const css = readdirSync(join(client, "_astro"))
      .filter((file) => file.endsWith(".css"))
      .map((file) => readFileSync(join(client, "_astro", file), "utf8"))
      .join("\n");
    expect(css).toMatch(/\.sr-only\s*[,{]/);
  });

  it("serves the roll of honour's photo (also its social card) from this site", () => {
    const out = html("/posts/our-2024-toilet-roll-of-honour");
    const image = "/images/uploads/trafalgar-square-fourth-plinth-and-toilets.jpg";
    expect(out).toContain(`<meta property="og:image" content="${SITE}${image}">`);
    expect(existsSync(join(client, image))).toBe(true);
    expect(out).not.toContain("upload.wikimedia.org/wikipedia/commons/thumb");
  });

  it("lists every published post on /posts, newest first", () => {
    const out = html("/posts");
    expect(decode(out)).toContain("<title>Blog – Toilet Map</title>");
    const order = [
      ...out.matchAll(/<h2 class="post-list__title[^"]*"[^>]*><a href="([^"]+)"/g),
    ].map((m) => m[1]);
    const expected = [...posts]
      .sort((a, b) => b.data.date.getTime() - a.data.date.getTime())
      .map((post) => postPath(post.id));
    expect(order).toEqual(expected.slice(0, 20));
    expectStaticShell(out);
  });
});
