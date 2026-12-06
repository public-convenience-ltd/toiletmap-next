/**
 * Ports of the local e2e stack. The defaults are the usual dev ports (and what CI uses);
 * set these to run a second stack beside the first, e.g. from another checkout:
 *
 *   E2E_CLIENT_PORT     astro dev                      (default 4321)
 *   E2E_SERVER_PORT     toiletmap-server, wrangler dev (default 8787)
 *   E2E_AUTH_PORT       the mock Auth0 server          (default 44555)
 *   E2E_INSPECTOR_PORT  wrangler dev's inspector       (default 9229)
 *
 * A second stack also needs its own database (E2E_DATABASE_URL for the tests, and
 * CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_TEST_HYPERDRIVE for the server).
 * Kept free of other state, so playwright.config.ts can import it.
 */
function port(name: string, fallback: number): number {
  const value = process.env[name];
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65_535) {
    throw new Error(`${name} must be a port number (1-65535), got "${value}"`);
  }
  return parsed;
}

export const CLIENT_PORT = port("E2E_CLIENT_PORT", 4321);
export const SERVER_PORT = port("E2E_SERVER_PORT", 8787);
export const AUTH_PORT = port("E2E_AUTH_PORT", 44555);
export const INSPECTOR_PORT = port("E2E_INSPECTOR_PORT", 9229);

export const DEFAULT_SERVER_URL = "http://localhost:8787";
export const DEFAULT_AUTH_URL = "http://127.0.0.1:44555";

export const CLIENT_URL = process.env.E2E_CLIENT_URL ?? `http://localhost:${CLIENT_PORT}`;
export const SERVER_URL = process.env.E2E_SERVER_URL ?? `http://localhost:${SERVER_PORT}`;
export const AUTH_URL = process.env.E2E_AUTH_URL ?? `http://127.0.0.1:${AUTH_PORT}`;
