import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { Env } from "../../../types";
import { Button, Notice, PageHeader, Stack } from "../../components/ds";
import { Layout } from "../../components/Layout";
import { siteUrl } from "../../utils/site-url";

/**
 * A failed admin sign-in (the OAuth callback): the reason, and a way to try again. The
 * reason is one of the callback's fixed messages, never anything from the request.
 */
export const renderSignInError = (
  c: Context<{ Bindings: Env }>,
  reason: string,
  status: ContentfulStatusCode,
) => {
  const homeUrl = siteUrl(c, "/");
  return c.html(
    <Layout title="Sign-in failed" nav="none" mainClass="admin-main--narrow">
      <Stack space="m">
        <PageHeader title="Sign-in failed" />
        <Notice tone="error" title={reason} announce="off">
          <p>Nothing was changed. Try signing in again.</p>
        </Notice>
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
    status,
  );
};
