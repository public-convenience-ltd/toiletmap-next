import type { APIRoute } from "astro";
import { legacyRedirectResponse } from "../../utils/legacyRedirects";

/**
 * The legacy explorer's other pages (/explorer/search, /explorer/loos/:id, ...): 301 to the
 * explorer page (index.astro) or a toilet's page. See src/utils/legacyRedirects.ts and
 * docs/security.md.
 */
export const prerender = false;

export const ALL: APIRoute = ({ url }) => legacyRedirectResponse(url);
