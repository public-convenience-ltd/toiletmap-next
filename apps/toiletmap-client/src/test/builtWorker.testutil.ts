/**
 * The built site (`astro build` output in dist/) for the render tests: the worker
 * (dist/server/entry.mjs) and the static files (dist/client).
 *
 * `hasBuild` is what those tests skip on. Without a build, or with one from before the routes
 * or files a test needs, they skip locally (a plain `pnpm test`). In CI they fail instead: the
 * client job builds before it runs the tests, so a missing build, route or page is a bug there.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const DIST = resolve(import.meta.dirname, "../../dist");
export const DIST_CLIENT = join(DIST, "client");
const ENTRY = join(DIST, "server/entry.mjs");

export type WorkerHandler = {
  fetch: (req: Request, env: unknown, ctx: unknown) => Promise<Response>;
};

/**
 * Whether dist/ has the worker with every route in `routes` (as Astro names them, such as
 * "/robots.txt" or "/loos/[id]") and every file in `files` (paths under dist/client).
 * Throws instead of returning false when the CI environment variable is set.
 */
export function hasBuild({ routes = [], files = [] }: { routes?: string[]; files?: string[] }) {
  const missing: string[] = [];
  if (routes.length > 0) {
    if (!existsSync(ENTRY)) {
      missing.push("dist/server/entry.mjs");
    } else {
      const entry = readFileSync(ENTRY, "utf8");
      missing.push(
        ...routes
          .filter((route) => !entry.includes(`"route":"${route}"`))
          .map((route) => `the route ${route}`),
      );
    }
  }
  missing.push(...files.filter((file) => !existsSync(join(DIST_CLIENT, file))));
  if (missing.length === 0) return true;
  const ci = process.env.CI;
  if (ci && ci !== "false" && ci !== "0") {
    throw new Error(`The client build is missing ${missing.join(", ")}. Run \`pnpm build\` first.`);
  }
  return false;
}

/** The built worker's fetch handler. Check `hasBuild` first. */
export async function builtWorker(): Promise<WorkerHandler> {
  const entry = (await import(/* @vite-ignore */ pathToFileURL(ENTRY).href)) as {
    default: WorkerHandler;
  };
  return entry.default;
}
