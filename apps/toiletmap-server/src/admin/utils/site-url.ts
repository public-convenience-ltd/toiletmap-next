import type { Context } from "hono";
import type { Env } from "../../types";

/**
 * The public site's origin from `PUBLIC_SITE_URL`, or null when it is unset
 * or not an absolute http(s) URL. Only the origin is kept, so a trailing
 * slash or path in the var does not change the links.
 */
export const siteOrigin = (value: string | undefined): string | null => {
  const raw = value?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
};

/**
 * A link to `path` on the public site, where admins add and change toilets.
 * Returns null when `PUBLIC_SITE_URL` is unset or invalid, or when `path` is
 * not a site-relative path (it must start with one '/'), so callers hide the
 * link instead of rendering a broken one.
 */
export const siteUrl = (c: Context<{ Bindings: Env }>, path: string): string | null => {
  const origin = siteOrigin(c.env?.PUBLIC_SITE_URL);
  if (!origin) return null;
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return null;
  return `${origin}${path}`;
};
