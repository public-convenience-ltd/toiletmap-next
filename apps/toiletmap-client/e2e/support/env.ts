/**
 * URLs of the local stack the e2e suite runs against (support/ports.ts): the client, the
 * server, and the mock Auth0 server (scripts/start-auth-server.ts, started by Playwright or
 * by `pnpm --filter toiletmap-server dev`). Set E2E_*_PORT, or E2E_*_URL for unusual setups.
 */
export { AUTH_URL, CLIENT_URL, SERVER_URL } from "./ports";
/** Must match AUTH0_AUDIENCE of the server (wrangler.jsonc vars) and e2e/wrangler.e2e.jsonc. */
export const AUTH_AUDIENCE = "https://toiletmap.org.uk";

/** Unique per Playwright run, so leftover rows from aborted runs are easy to spot. */
export const RUN_ID = process.env.E2E_RUN_ID ?? Date.now().toString(36);
