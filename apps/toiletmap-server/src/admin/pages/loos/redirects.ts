import type { Context } from "hono";
import type { Env } from "../../../types";
import { siteUrl } from "../../utils/site-url";

// Toilets are added and edited on the public site, with the same flow as
// everyone else. These old admin form URLs redirect there so bookmarks keep
// working; without PUBLIC_SITE_URL they go back to the toilet list.

export const loosCreate = (c: Context<{ Bindings: Env }>) =>
  c.redirect(siteUrl(c, "/loos/add") ?? "/admin/loos", 302);

export const looEdit = (c: Context<{ Bindings: Env }>) => {
  const id = c.req.param("id") ?? "";
  return c.redirect(siteUrl(c, `/loos/${encodeURIComponent(id)}/edit`) ?? "/admin/loos", 302);
};
