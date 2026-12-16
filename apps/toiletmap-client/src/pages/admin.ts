import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";
import { getUpstreamApiUrl } from "../server/proxy";
import { ADMIN_PATH } from "../utils/siteNav";

/**
 * /admin: the menu's "Admin" link (siteNavLinks) goes here, and this sends the browser on to the
 * admin tool on the server worker: the matching preview server on a preview host, PUBLIC_API_URL
 * otherwise, which prerendered pages cannot know. It redirects anyone: the admin tool signs
 * people in and checks access itself. Only this exact path; nothing is forwarded.
 */
export const prerender = false;

export const GET: APIRoute = ({ url }) =>
  new Response(null, {
    status: 302,
    headers: {
      Location: `${getUpstreamApiUrl(env, url).replace(/\/+$/, "")}${ADMIN_PATH}`,
      "Cache-Control": "no-store",
    },
  });
