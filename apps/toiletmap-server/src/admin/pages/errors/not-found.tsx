import type { AppContext } from "../../../types";
import { Button, Notice, PageHeader, Stack } from "../../components/ds";
import { Layout } from "../../components/Layout";

/**
 * An admin path that names no page (404). Only a signed-in admin sees it: the admin router's
 * sign-in and role checks run first, so a signed-out visitor is still sent to sign in.
 */
export const renderAdminNotFound = (c: AppContext) =>
  c.html(
    <Layout title="Page not found" mainClass="admin-main--narrow">
      <Stack space="m">
        <PageHeader title="Page not found" />
        <Notice tone="warning" announce="off">
          <p>There is no admin page at this address.</p>
        </Notice>
        <div class="admin-actions">
          <Button href="/admin">Back to the Overview</Button>
        </div>
      </Stack>
    </Layout>,
    404,
  );
