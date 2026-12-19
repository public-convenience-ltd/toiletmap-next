import type { APIRoute } from "astro";
import { CONTACT_PATH } from "../api/feedback";

/**
 * /feedback was the message form's own page; the form is now on /contact. A permanent (301)
 * redirect that keeps the query, so `?loo=<id>` links are still about their toilet.
 */
export const prerender = false;

export const GET: APIRoute = ({ url }) =>
  new Response(null, {
    status: 301,
    headers: {
      location: `${CONTACT_PATH}${url.search}`,
      "cache-control": "public, max-age=3600",
    },
  });
