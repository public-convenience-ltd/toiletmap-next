import type { AdminDenialReason } from "../../../auth/access";
import { ADMIN_PERMISSION } from "../../../common/permissions";
import type { AppContext, RequestUser } from "../../../types";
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

type AccessUnconfirmedProps = {
  user?: RequestUser;
  reason: Exclude<AdminDenialReason, "not_admin">;
  isPreview: boolean;
  retryHref: string;
};

/** What went wrong and what to do, in the order a reader needs them. */
const unconfirmedAdvice = ({ reason, isPreview }: AccessUnconfirmedProps) => {
  if (reason === "unreachable") {
    return <p>Auth0 did not answer. This is usually brief. Please try again in a few minutes.</p>;
  }
  if (isPreview) {
    return (
      <p>
        This is a preview deployment, and it does not have the Auth0 Management API secrets it needs
        to check. Ask the project owner to set the <code>PREVIEW_AUTH0_MANAGEMENT_CLIENT_ID</code>{" "}
        and <code>PREVIEW_AUTH0_MANAGEMENT_CLIENT_SECRET</code> GitHub secrets, then deploy this
        preview again.
      </p>
    );
  }
  return (
    <p>
      This deployment's Auth0 Management API secrets, which it needs to check, are missing or could
      not be used. Ask the project owner to set <code>AUTH0_MANAGEMENT_CLIENT_ID</code> and{" "}
      <code>AUTH0_MANAGEMENT_CLIENT_SECRET</code>.
    </p>
  );
};

const AccessUnconfirmedPage = (props: AccessUnconfirmedProps) => {
  const displayName = getDisplayName(props.user);
  const identityLabel = getIdentityLabel(props.user);

  return (
    <Layout title="Admin access could not be checked" nav="sign-out" mainClass="admin-main--narrow">
      <Stack space="m">
        <PageHeader title="Admin access could not be checked" />
        <Notice tone="warning" announce="off">
          <p>
            Hi {displayName}. We could not check with Auth0 that your account is an admin, so the
            admin tools are closed for now. This does not mean your account has lost admin access.
          </p>
          {unconfirmedAdvice(props)}
          {identityLabel && (
            <p>
              You are signed in as <strong>{identityLabel}</strong>.
            </p>
          )}
        </Notice>
        <div class="admin-actions">
          <Button href={props.retryHref}>Try again</Button>
          <Button href="/admin/logout" variant="secondary">
            Sign out
          </Button>
        </div>
      </Stack>
    </Layout>
  );
};

/**
 * The page for a denied admin request. A confirmed denial (not an admin, or
 * blocked) gets "Admin access required"; when Auth0 could not be asked or did
 * not answer, the page says so instead, and the session is kept.
 */
export const renderAdminDenied = (c: AppContext, reason: AdminDenialReason) => {
  if (reason === "not_admin") return renderAccessDenied(c);
  // A GET can be retried where it was, filters and all; a refused form post
  // goes back to the dashboard.
  const url = new URL(c.req.url);
  const retryHref = c.req.method === "GET" ? `${url.pathname}${url.search}` : "/admin";
  return c.html(
    <AccessUnconfirmedPage
      user={c.get("user")}
      reason={reason}
      isPreview={c.env.ENVIRONMENT === "preview"}
      retryHref={retryHref}
    />,
    403,
  );
};

export const renderAccessDenied = (c: AppContext, user?: RequestUser) =>
  c.html(<AccessDeniedPage user={user ?? c.get("user")} homeUrl={siteUrl(c, "/")} />, 403);
