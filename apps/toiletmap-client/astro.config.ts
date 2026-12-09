import { execFileSync } from "node:child_process";
import cloudflare from "@astrojs/cloudflare";
import preact from "@astrojs/preact";
import { defineConfig } from "astro/config";
import { devCloudflareEnv } from "./src/integrations/devCloudflareEnv";
import fontLicence from "./src/integrations/fontLicence";
import securityHeaders from "./src/integrations/securityHeaders";

/**
 * The commit this build is from, for the developer tools' Environment section (short hash, or
 * "" when unknown). CI sets GITHUB_SHA (Cloudflare's builds WORKERS_CI_COMMIT_SHA); locally,
 * git is asked. Vite exposes PUBLIC_* process.env vars as import.meta.env.PUBLIC_*; only the
 * developer tools read it, so only their chunk carries it.
 */
function buildCommit(): string {
  const fromCi = process.env.GITHUB_SHA || process.env.WORKERS_CI_COMMIT_SHA;
  if (fromCi) return fromCi.slice(0, 7);
  try {
    return execFileSync("git", ["rev-parse", "--short=7", "HEAD"], {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  } catch {
    return "";
  }
}

process.env.PUBLIC_BUILD_COMMIT ??= buildCommit();

// `astro dev` started any way at all (VS Code, a bare `astro dev`) uses env.development.
const devEnv = devCloudflareEnv(process.argv, process.env);
if (devEnv) process.env.CLOUDFLARE_ENV = devEnv;

// https://astro.build/config
export default defineConfig({
  // Absolute URLs in canonicals, social cards, the sitemap, robots.txt and RSS. Previews keep
  // the production default (their pages are noindex anyway); set SITE_URL to override.
  site: process.env.SITE_URL || "https://www.toiletmap.org.uk",
  output: "server",
  // Prerendered pages build to about.html, app/privacy.html, posts.html, ... (not
  // about/index.html), so the static assets serve them at /about and /app/privacy exactly,
  // with no redirect to a trailing slash (the app store links /app/privacy).
  build: { format: "file" },
  adapter: cloudflare(),
  // securityHeaders: CSP and security headers for static assets in _headers (docs/security.md).
  // fontLicence: Open Sans's licence next to the self-hosted font.
  integrations: [preact(), securityHeaders(), fontLicence()],
  // The dev toolbar floats over the bottom of the page, where the map's details sheet sits.
  // The Playwright run (playwright.config.ts) turns it off so it can't take the sheet's taps.
  devToolbar: { enabled: process.env.ASTRO_DEV_TOOLBAR !== "off" },
  // Font files stay files, never data: URLs inlined into the stylesheet (Vite inlines assets
  // under 4 KiB): every page would download them, whatever their unicode-range.
  vite: { build: { assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined) } },
  server: {
    port: 4321,
  },
});
