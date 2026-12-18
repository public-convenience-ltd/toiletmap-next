import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";
import {
  AUTH_PORT,
  AUTH_URL,
  CLIENT_PORT,
  CLIENT_URL,
  DEFAULT_AUTH_URL,
  DEFAULT_SERVER_URL,
  INSPECTOR_PORT,
  SERVER_PORT,
  SERVER_URL,
} from "./e2e/support/ports";

/**
 * End-to-end tests for the client (see e2e/README.md).
 *
 * Runs against the real local stack:
 *   - local Supabase Postgres on :54322 (must already be running; never started here),
 *   - the server's mock Auth0 on :44555 (`pnpm --filter toiletmap-server auth:server`),
 *   - toiletmap-server via wrangler dev on :8787 (`pnpm --filter toiletmap-server dev:server`,
 *     after building its admin UI into public/admin, which wrangler serves as assets),
 *   - this client via `astro dev` on :4321, configured by e2e/wrangler.e2e.jsonc.
 *
 * The ports can be changed to run a second stack beside the first (e2e/support/ports.ts).
 */

const isCI = !!process.env.CI;
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

// One id for the whole run, inherited by every worker process.
process.env.E2E_RUN_ID ??= Date.now().toString(36);

/**
 * Web server output (timestamped, see e2e/support/log-web-server.ts) and
 * wrangler's own debug logs end up here; CI uploads the folder with the report.
 */
const LOG_DIR = fileURLToPath(new URL("./e2e/.logs", import.meta.url));
const LOG_WRAPPER = fileURLToPath(new URL("./e2e/support/log-web-server.ts", import.meta.url));
const logged = (name: string, command: string) =>
  `node ${JSON.stringify(LOG_WRAPPER)} ${JSON.stringify(`${LOG_DIR}/${name}.log`)} ${command}`;

/**
 * wrangler dev on its own (not `pnpm --filter toiletmap-server dev`, whose
 * `concurrently` outlives a crashed wrangler), so that when wrangler exits the
 * log wrapper sees it and restarts it. The admin UI build takes about a second.
 */
const SERVER_COMMAND = `sh -c ${JSON.stringify(
  "pnpm --filter toiletmap-server build:client && exec pnpm --filter toiletmap-server dev:server " +
    [
      `--port ${SERVER_PORT}`,
      `--inspector-port ${INSPECTOR_PORT}`,
      // The server's own URLs and the browser origins it accepts, for non-default ports.
      `--var AUTH0_ISSUER_BASE_URL:${AUTH_URL}/`,
      `--var AUTH0_REDIRECT_URI:${SERVER_URL}/admin/callback`,
      `--var ALLOWED_ORIGINS:${SERVER_URL},${CLIENT_URL}`,
    ].join(" "),
)}`;

/**
 * The client's wrangler config: e2e/wrangler.e2e.jsonc, or a copy pointing at the server and
 * mock Auth0 on non-default ports (written next to it, so wrangler still finds no .dev.vars).
 * Written only when its content changes: this config is evaluated in every worker process,
 * and the Cloudflare Vite plugin restarts the dev server whenever the file is written.
 */
function clientWranglerConfig(): string {
  const source = "e2e/wrangler.e2e.jsonc";
  if (SERVER_URL === DEFAULT_SERVER_URL && AUTH_URL === DEFAULT_AUTH_URL) return source;
  const path = "e2e/.wrangler.e2e.ports.jsonc";
  const text = readFileSync(new URL(source, import.meta.url), "utf8");
  const replaced = text
    .replace(`"PUBLIC_API_URL": "${DEFAULT_SERVER_URL}"`, `"PUBLIC_API_URL": "${SERVER_URL}"`)
    .replace(
      `"AUTH0_ISSUER_BASE_URL": "${DEFAULT_AUTH_URL}/"`,
      `"AUTH0_ISSUER_BASE_URL": "${AUTH_URL}/"`,
    );
  if (!replaced.includes(`"${SERVER_URL}"`) || !replaced.includes(`"${AUTH_URL}/"`)) {
    throw new Error(`${source}: PUBLIC_API_URL or AUTH0_ISSUER_BASE_URL not found to re-point`);
  }
  const target = new URL(path, import.meta.url);
  if (!existsSync(target) || readFileSync(target, "utf8") !== replaced) {
    writeFileSync(target, replaced);
  }
  return path;
}

/**
 * Specs that also run on both phones: what they check depends on the screen, touch or the
 * browser's layout. Specs about data and saving (edit, report, freshness, …) run on desktop
 * Chromium only, apart from one save journey on mobile WebKit (below).
 */
const MOBILE_SPECS = [
  "map.spec.ts",
  "layout.spec.ts",
  "picker.spec.ts",
  "panel.spec.ts",
  // The developer tools panel, opened by touch on a phone.
  "devtools.spec.ts",
  // Content pages: text pages must scroll on phones (the blog and CMS tests are @desktop).
  "content.spec.ts",
];

/** Specs that also run on a phone in landscape. */
const LANDSCAPE_SPECS = ["panel.spec.ts", "layout.spec.ts"];

/**
 * Tags that keep a test to some projects, so no test is started only to skip itself:
 * `@desktop` desktop-chromium only, `@pixel` mobile-chromium only, `@iphone` mobile-webkit
 * only, `@landscape` the landscape projects only, `@not-landscape` all but the landscape
 * projects (tests that set their own viewport size, which would repeat the portrait run on the
 * same device), `@not-iphone` all but mobile-webkit. A test takes the tag in its details
 * (`{ tag: "@desktop" }`); a describe in its title, which Biome's Playwright rules expect.
 */
const ONLY_ELSEWHERE = {
  desktop: /@pixel|@iphone|@landscape/,
  mobileChromium: /@desktop|@iphone|@landscape/,
  mobileWebkit: /@desktop|@pixel|@landscape|@not-iphone/,
  landscape: /@desktop|@pixel|@iphone|@not-landscape/,
};

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  // astro dev + wrangler dev are single processes; more workers mostly add contention.
  workers: isCI ? 2 : 4,
  timeout: 45_000,
  // Ends the run (and writes the report) before the CI job's 30-minute timeout kills it.
  globalTimeout: isCI ? 20 * 60_000 : undefined,
  expect: { timeout: 10_000 },
  // CI's JSON report feeds the job's list of tests that passed only on retry (ci.yml).
  reporter: isCI
    ? [
        ["github"],
        ["html", { open: "never", outputFolder: "playwright-report" }],
        ["json", { outputFile: "test-results/results.json" }],
      ]
    : [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  use: {
    baseURL: CLIENT_URL,
    trace: isCI ? "on-first-retry" : "retain-on-failure",
    screenshot: "only-on-failure",
    video: "off",
  },
  projects: [
    {
      name: "desktop-chromium",
      use: { ...devices["Desktop Chrome"] },
      grepInvert: ONLY_ELSEWHERE.desktop,
    },
    {
      name: "mobile-chromium",
      use: { ...devices["Pixel 7"] },
      // Key-state and banner screenshots (test-results/screenshots) on one phone too.
      testMatch: [...MOBILE_SPECS, "screenshots.spec.ts", "banners.spec.ts"],
      grepInvert: ONLY_ELSEWHERE.mobileChromium,
    },
    {
      name: "mobile-webkit",
      use: { ...devices["iPhone 13"] },
      // One save journey in WebKit: freshness.spec.ts's untagged test (the rest is @desktop).
      testMatch: [...MOBILE_SPECS, "freshness.spec.ts"],
      grepInvert: ONLY_ELSEWHERE.mobileWebkit,
    },
    {
      // A phone on its side: ≥768px wide but only 360px tall, so the panel is the card
      // (scrolling as a whole) and the map is a short strip.
      name: "mobile-landscape",
      use: { ...devices["Pixel 7 landscape"] },
      // Banner screenshots on one phone on its side too.
      testMatch: [...LANDSCAPE_SPECS, "banners.spec.ts"],
      grepInvert: ONLY_ELSEWHERE.landscape,
    },
    {
      // An iPhone on its side: under 768px wide (750×342) but short, so it gets the card too.
      name: "mobile-landscape-webkit",
      use: { ...devices["iPhone 13 landscape"] },
      testMatch: LANDSCAPE_SPECS,
      grepInvert: ONLY_ELSEWHERE.landscape,
    },
  ],
  // Started in order: the server before the client, so wrangler gets the
  // default inspector port (9229) and the client's Cloudflare Vite plugin falls
  // back to another. Each command's stdout + stderr is written to
  // e2e/.logs/<name>.log (stderr is also shown), and a command that exits
  // mid-run is restarted (up to 5 times, see e2e/support/log-web-server.ts);
  // reused servers (local runs only) are neither logged nor restarted.
  webServer: [
    {
      // Separate from wrangler, so a wrangler restart leaves it alone. It keeps its
      // signing key between starts (apps/toiletmap-server/scripts/start-auth-server.ts);
      // on a fresh CI runner that is a new key each run.
      name: "auth",
      command: logged("auth", "pnpm --filter toiletmap-server auth:server"),
      env: { AUTH_SERVER_PORT: String(AUTH_PORT) },
      cwd: repoRoot,
      url: `${AUTH_URL}/.well-known/jwks.json`,
      reuseExistingServer: !isCI,
      timeout: 60_000,
      stdout: "ignore",
      stderr: "pipe",
    },
    {
      name: "server",
      command: logged("server", SERVER_COMMAND),
      cwd: repoRoot,
      url: `${SERVER_URL}/`,
      reuseExistingServer: !isCI,
      timeout: 180_000,
      stdout: "ignore",
      stderr: "pipe",
      env: { WRANGLER_LOG_PATH: `${LOG_DIR}/wrangler` },
    },
    {
      name: "client",
      command: logged("client", `pnpm exec astro dev --port ${CLIENT_PORT}`),
      url: `${CLIENT_URL}/`,
      reuseExistingServer: !isCI,
      timeout: 180_000,
      stdout: "ignore",
      stderr: "pipe",
      env: {
        WRANGLER_LOG_PATH: `${LOG_DIR}/wrangler`,
        // Use the e2e-only wrangler config instead of wrangler.jsonc + .dev.vars.
        CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH: clientWranglerConfig(),
        // Astro 7 backgrounds `astro dev` when it detects an AI agent environment;
        // this marks the process as the dev server itself so it stays in the
        // foreground where Playwright can wait on and stop it.
        ASTRO_DEV_BACKGROUND: "1",
        // Astro's dev toolbar would cover the bottom of the screen (the details sheet).
        ASTRO_DEV_TOOLBAR: "off",
      },
    },
  ],
});
