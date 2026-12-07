/**
 * Helpers for the toilet pages (/loos/:id, /edit, /remove) that are safe anywhere. Loading
 * the toilet, which parses with Zod, is in src/server/loadLoo.ts.
 */

/**
 * Ids are 24 characters today; anything far outside what the API could accept (empty, very
 * long, or with characters that never appear in an id) is a 404 without a request.
 */
const PLAUSIBLE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isPlausibleLooId(id: string | null | undefined): id is string {
  return typeof id === "string" && PLAUSIBLE_ID.test(id);
}

/** How long the /loos/:id map page waits for the toilet before rendering without it. */
export const LOO_PAGE_TIMEOUT_MS = 2500;

/**
 * A body-less 404 for a page to return from its frontmatter: Astro then renders the site's
 * own 404 page (src/pages/404.astro) with that status.
 */
export const notFoundResponse = (): Response =>
  new Response(null, { status: 404, statusText: "Not Found" });
