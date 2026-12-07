import type { Context } from "hono";
import { ADMIN_PERMISSION } from "../../../common/permissions";
import type { AdminDenialReason } from "../../../middleware/require-admin-role";
import type { AppVariables, Env, RequestUser } from "../../../types";
import { Layout } from "../../components/Layout";

type AccessDeniedProps = {
  user?: RequestUser;
};

const getDisplayName = (user?: RequestUser) =>
  user?.name || user?.nickname || user?.email || user?.sub || "there";

const getIdentityLabel = (user?: RequestUser) =>
  user?.email || user?.name || user?.nickname || user?.sub || null;

const AccessDeniedPage = ({ user }: AccessDeniedProps) => {
  const displayName = getDisplayName(user);
  const identityLabel = getIdentityLabel(user);

  return (
    <Layout title="Admin access required">
      <section class="empty-state" style="margin-top: var(--space-xl);">
        <i class="fa-solid fa-user-shield" aria-hidden="true" />
        <h3>Admin access required</h3>
        <p>
          Hi {displayName}, your account does not have the required <code>{ADMIN_PERMISSION}</code>{" "}
          permission. The dataset explorer and contributor tooling are reserved for Toilet Map
          administrators.
        </p>
        {identityLabel && (
          <p style="margin-top: var(--space-s);">
            You are currently signed in as <strong>{identityLabel}</strong>.
          </p>
        )}
        <p style="margin-top: var(--space-s);">
          Please ask your project administrator to grant you access, or sign out below to switch to
          a different account.
        </p>
        <div
          style="
                        margin-top: var(--space-m);
                        display: flex;
                        gap: var(--space-s);
                        flex-wrap: wrap;
                        justify-content: center;
                    "
        >
          <a class="button" href="/admin/logout">
            Switch account
          </a>
          <a class="button button--secondary" href="/">
            Return to Toilet Map
          </a>
        </div>
      </section>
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
    return (
      <p style="margin-top: var(--space-s);">
        Auth0 did not answer. This is usually brief. Please try again in a few minutes.
      </p>
    );
  }
  if (isPreview) {
    return (
      <p style="margin-top: var(--space-s);">
        This is a preview deployment, and it does not have the Auth0 Management API secrets it needs
        to check. Ask the project owner to set the <code>PREVIEW_AUTH0_MANAGEMENT_CLIENT_ID</code>{" "}
        and <code>PREVIEW_AUTH0_MANAGEMENT_CLIENT_SECRET</code> GitHub secrets, then deploy this
        preview again.
      </p>
    );
  }
  return (
    <p style="margin-top: var(--space-s);">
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
    <Layout title="Admin access could not be checked">
      <section class="empty-state" style="margin-top: var(--space-xl);">
        <i class="fa-solid fa-plug-circle-exclamation" aria-hidden="true" />
        <h3>Admin access could not be checked</h3>
        <p>
          Hi {displayName}. We could not check with Auth0 that your account is an admin, so the
          admin tools are closed for now. This does not mean your account has lost admin access.
        </p>
        {unconfirmedAdvice(props)}
        {identityLabel && (
          <p style="margin-top: var(--space-s);">
            You are signed in as <strong>{identityLabel}</strong>.
          </p>
        )}
        <div
          style="
                        margin-top: var(--space-m);
                        display: flex;
                        gap: var(--space-s);
                        flex-wrap: wrap;
                        justify-content: center;
                    "
        >
          <a class="button" href={props.retryHref}>
            Try again
          </a>
          <a class="button button--secondary" href="/admin/logout">
            Sign out
          </a>
        </div>
      </section>
    </Layout>
  );
};

/**
 * The page for a denied admin request. A confirmed denial (not an admin, or
 * blocked) gets "Admin access required"; when Auth0 could not be asked or did
 * not answer, the page says so instead, and the session is kept.
 */
export const renderAdminDenied = (
  c: Context<{ Bindings: Env; Variables: AppVariables }>,
  reason: AdminDenialReason,
) => {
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

export const renderAccessDenied = (
  c: Context<{ Bindings: Env; Variables: AppVariables }>,
  user?: RequestUser,
) => c.html(<AccessDeniedPage user={user ?? c.get("user")} />, 403);
