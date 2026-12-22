import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";
import { ACCESS_TOKEN_COOKIE, ADMIN_LINK_COOKIE, SIGNED_IN_COOKIE } from "../../utils/session";

// Attributes must match what was set in /auth/callback so browsers honour the deletion
const TOKEN_CLEAR_OPTS = { httpOnly: true, secure: true, sameSite: "lax" as const, path: "/" };
const FLAG_CLEAR_OPTS = { httpOnly: false, secure: true, sameSite: "lax" as const, path: "/" };

export const GET: APIRoute = ({ cookies, redirect, url }) => {
  // The plain names too: sessions from before the `__Host-` prefix had them. Sign-in no longer
  // sets `id_token` at all, but on localhost the admin's sign-in does, in the same jar.
  for (const name of [ACCESS_TOKEN_COOKIE, "access_token", "id_token"]) {
    cookies.delete(name, TOKEN_CLEAR_OPTS);
  }
  for (const name of [SIGNED_IN_COOKIE, ADMIN_LINK_COOKIE, "signed_in", "admin_link"]) {
    cookies.delete(name, FLAG_CLEAR_OPTS);
  }

  // Redirect through Auth0's logout endpoint to terminate the SSO session.
  // Without this the Auth0 cookie stays active and the user is silently
  // re-authenticated on the next login attempt.
  const issuerBase = env.AUTH0_ISSUER_BASE_URL?.replace(/\/$/, "");
  const clientId = env.AUTH0_CLIENT_ID;
  if (issuerBase && clientId) {
    const auth0LogoutUrl = new URL(`${issuerBase}/v2/logout`);
    auth0LogoutUrl.searchParams.set("client_id", clientId);
    auth0LogoutUrl.searchParams.set("returnTo", url.origin);
    return redirect(auth0LogoutUrl.toString());
  }

  return redirect("/");
};
