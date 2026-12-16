import type { Context } from "hono";
import type { Env } from "../../../types";
import { Button, PageHeader, Stack } from "../../components/ds";
import { Layout } from "../../components/Layout";
import { siteUrl } from "../../utils/site-url";

/**
 * GET /admin/signed-out: where /admin/logout lands. It needs no session and changes nothing,
 * so a visitor who is still signed in just sees the page. Not for search engines.
 */
export const signedOut = (c: Context<{ Bindings: Env }>) => {
  const homeUrl = siteUrl(c, "/");
  c.header("X-Robots-Tag", "noindex");
  return c.html(
    <Layout title="Signed out" nav="none" mainClass="admin-main--narrow">
      <Stack space="m">
        <PageHeader title="You have signed out of the admin" />
        <div class="admin-actions">
          <Button href="/admin/login">Sign in again</Button>
          {homeUrl && (
            <Button href={homeUrl} variant="secondary">
              Return to Toilet Map
            </Button>
          )}
        </div>
      </Stack>
    </Layout>,
  );
};
