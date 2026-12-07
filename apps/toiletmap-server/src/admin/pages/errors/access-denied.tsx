import type { Context } from "hono";
import { ADMIN_PERMISSION } from "../../../common/permissions";
import type { AppVariables, Env, RequestUser } from "../../../types";
import { Button, Notice, PageHeader, Stack } from "../../components/ds";
import { Layout } from "../../components/Layout";
import { siteUrl } from "../../utils/site-url";

type AccessDeniedProps = {
  user?: RequestUser;
  homeUrl: string | null;
};

const getDisplayName = (user?: RequestUser) =>
  user?.name || user?.nickname || user?.email || user?.sub || "there";

const getIdentityLabel = (user?: RequestUser) =>
  user?.email || user?.name || user?.nickname || user?.sub || null;

const AccessDeniedPage = ({ user, homeUrl }: AccessDeniedProps) => {
  const displayName = getDisplayName(user);
  const identityLabel = getIdentityLabel(user);

  return (
    <Layout title="Admin access required" nav="sign-out" mainClass="admin-main--narrow">
      <Stack space="m">
        <PageHeader title="Admin access required" />
        <Notice tone="warning" announce="off">
          <p>
            Hi {displayName}, your account does not have the required{" "}
            <code>{ADMIN_PERMISSION}</code> permission. The admin is only for Toilet Map
            administrators.
          </p>
          {identityLabel && (
            <p>
              You are currently signed in as <strong>{identityLabel}</strong>.
            </p>
          )}
          <p>
            Please ask your project administrator to grant you access, or sign out below to switch
            to a different account.
          </p>
        </Notice>
        <div class="admin-actions">
          <Button href="/admin/logout">Switch account</Button>
          {homeUrl && (
            <Button href={homeUrl} variant="secondary">
              Return to Toilet Map
            </Button>
          )}
        </div>
      </Stack>
    </Layout>
  );
};

export const renderAccessDenied = (
  c: Context<{ Bindings: Env; Variables: AppVariables }>,
  user?: RequestUser,
) => c.html(<AccessDeniedPage user={user ?? c.get("user")} homeUrl={siteUrl(c, "/")} />, 403);
