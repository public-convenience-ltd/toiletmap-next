import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { Button, Notice, PageHeader, Stack } from "../../components/ds";
import { Layout } from "../../components/Layout";

/**
 * A failed admin sign-in (the OAuth callback): the reason, and a way to try again. The
 * reason is one of the callback's fixed messages, never anything from the request.
 */
export const renderSignInError = (c: Context, reason: string, status: ContentfulStatusCode) =>
  c.html(
    <Layout title="Sign-in failed" nav="none" mainClass="admin-main--narrow">
      <Stack space="m">
        <PageHeader title="Sign-in failed" />
        <Notice tone="error" title={reason} announce="off">
          <p>Nothing was changed. Try signing in again.</p>
        </Notice>
        <div class="admin-actions">
          <Button href="/admin/login">Sign in again</Button>
          <Button href="/" variant="secondary">
            Return to Toilet Map
          </Button>
        </div>
      </Stack>
    </Layout>,
    status,
  );
