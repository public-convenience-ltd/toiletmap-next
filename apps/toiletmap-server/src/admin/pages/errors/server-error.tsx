import type { Context } from "hono";
import { Button, Notice, PageHeader, Stack } from "../../components/ds";
import { Layout } from "../../components/Layout";

/**
 * The page for an error nothing else handled under /admin (500). It has no admin links in the
 * header: the error may have come before the visitor was confirmed as an admin.
 */
export const renderAdminServerError = (c: Context) =>
  c.html(
    <Layout title="Something went wrong" nav="none" mainClass="admin-main--narrow">
      <Stack space="m">
        <PageHeader title="Something went wrong" />
        <Notice tone="error" announce="off">
          <p>The admin could not finish this request. Please try again.</p>
        </Notice>
        <div class="admin-actions">
          <Button href="/admin">Back to the Overview</Button>
        </div>
      </Stack>
    </Layout>,
    500,
  );
