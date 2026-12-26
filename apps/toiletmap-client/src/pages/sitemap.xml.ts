import { getCollection } from "astro:content";
import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";
import { buildUrlset, fetchActiveLooIds, sitemapEntries, sitemapResponse } from "../server/sitemap";

/** The sitemap. Server-rendered, because the toilets come from the API. */
export const prerender = false;

export const GET: APIRoute = async ({ request, site, url }) => {
  let looIds: string[];
  try {
    looIds = await fetchActiveLooIds(env, url, request.headers.get("cf-connecting-ip"));
  } catch (error) {
    // Better no sitemap for ten minutes than one that silently drops every toilet.
    console.error("Sitemap: could not list toilets:", error);
    return sitemapResponse(null);
  }
  const [pages, posts] = await Promise.all([getCollection("pages"), getCollection("posts")]);
  return sitemapResponse(buildUrlset(sitemapEntries({ site, pages, posts, looIds })));
};
