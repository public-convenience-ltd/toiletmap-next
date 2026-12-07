// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { env as workerEnv } from "./test/cloudflare-workers.stub";

/**
 * The developer tools against the built worker (a production build, so not `astro dev`): what
 * a page sends depends only on the worker's ENVIRONMENT. Needs dist/ from `astro build`, like
 * render.test.ts, and is skipped without it.
 */
const entryPath = resolve(import.meta.dirname, "../dist/server/entry.mjs");
const distExists = existsSync(entryPath);
const clientDir = resolve(import.meta.dirname, "../dist/client");

/** Every class in DeveloperTools.css starts with this (CSS modules would keep it in the hash). */
const TOOLS_CSS = "developer-tools__";

/** The page's HTML plus every stylesheet it links to, as one string. */
function pageWithStyles(html: string): string {
  const linked = [...html.matchAll(/<link[^>]+href="(\/_astro\/[^"]+\.css)"/g)].map(([, href]) =>
    readFileSync(resolve(clientDir, `.${href}`), "utf8"),
  );
  return [html, ...linked].join("\n");
}

type Handler = { fetch: (req: Request, env: unknown, ctx: unknown) => Promise<Response> };
const ctx = { waitUntil: () => undefined };

async function get(path: string, environment: string | undefined): Promise<Response> {
  const bindings = {
    ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
    PUBLIC_API_URL: "https://toiletmap-server.example.dev",
    ENVIRONMENT: environment,
  };
  Object.assign(workerEnv, bindings);
  const entry = (await import(/* @vite-ignore */ pathToFileURL(entryPath).href)) as {
    default: Handler;
  };
  return entry.default.fetch(new Request(`http://localhost:4321${path}`), bindings, ctx);
}

afterEach(() => {
  Object.assign(workerEnv, { ENVIRONMENT: undefined });
});

describe("developer tools in the built worker (needs dist/)", () => {
  it.skipIf(!distExists).each(["production", undefined, "staging"])(
    "ENVIRONMENT=%s: the map page carries no developer data and /dev/components is a 404",
    async (environment) => {
      const map = await get("/", environment);
      expect(map.status).toBe(200);
      const html = await map.text();
      // No developer prop for the map island.
      expect(html).not.toContain("serverUrl");
      // None of the tools' CSS, inline or linked (as a CSS module it was in every map page).
      expect(pageWithStyles(html)).not.toContain(TOOLS_CSS);

      const sink = await get("/dev/components", environment);
      expect(sink.status).toBe(404);
    },
  );

  it.skipIf(!distExists)(
    "the tools' CSS is in their own lazy chunk, so the check above can fail",
    () => {
      const assets = resolve(clientDir, "_astro");
      const holders = readdirSync(assets).filter((name) =>
        readFileSync(resolve(assets, name), "utf8").includes(`.${TOOLS_CSS}panel`),
      );
      expect(holders.length).toBeGreaterThan(0);
      expect(holders.every((name) => /^DeveloperTools\.[\w-]+\.js$/.test(name))).toBe(true);
    },
  );

  it.skipIf(!distExists).each(["preview", "development", "local"])(
    "ENVIRONMENT=%s: the map page gets the developer data and /dev/components is served",
    async (environment) => {
      const html = await (await get("/", environment)).text();
      expect(html).toContain("serverUrl");
      expect(html).toContain("toiletmap-server.example.dev");

      const sink = await get("/dev/components", environment);
      expect(sink.status).toBe(200);
    },
  );
});
