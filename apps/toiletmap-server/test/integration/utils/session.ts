import { __adminRoleTestUtils } from "../../../src/auth/auth0-lookups";
import { getTestContext } from "../setup";

/** The origin `callApi` sends requests to (see test-client.ts). */
export const TEST_ORIGIN = "https://integration.test";

export interface SessionCookieOptions {
  sub: string;
  /** Default none; `null` leaves the claim out of both tokens. */
  permissions?: string[] | null;
  /** Profile claims carried by the id_token (the server reads name and email from it). */
  profile?: { name?: string; nickname?: string; email?: string };
  /** For a worker whose ENVIRONMENT is not `development`: the cookies' `__Host-` names. */
  deployed?: boolean;
}

/** The claims to put in a test token (see auth-server.ts's `issueToken`). */
export type TokenClaims = Parameters<ReturnType<typeof getTestContext>["issueToken"]>[0];

/**
 * An `Authorization: Bearer` header with a mock Auth0 access token. The
 * default token is a signed-in user with no permissions; pass
 * `{ permissions: ["access:admin"] }` for an admin.
 */
export const bearer = (claims?: TokenClaims) => ({
  Authorization: `Bearer ${getTestContext().issueToken(claims)}`,
});

/**
 * {@link bearer} for a signed-in caller whose loo writes are queued for moderation (202, no
 * `reason`) and needs no Auth0 Management stub: a machine-to-machine token without
 * `access:admin` (`canWriteDirectly` in src/auth/access.ts). Give a test its own `sub` (ending
 * in `@clients`) where changes are matched by sender: repeated creates, the review queue's
 * "same account". Other claims go in `claims`; the contributor name is
 * `{ app_metadata: { nickname } }` (the tests' `AUTH0_PROFILE_KEY`).
 */
export const queuedBearer = (sub = "queued-writer@clients", claims: TokenClaims = {}) =>
  bearer({ sub, gty: "client-credentials", ...claims });

/**
 * The cookies the admin sign-in sets (src/admin/auth.ts): an access token for
 * the API audience and an id_token for the client id, nothing else.
 */
export const sessionCookie = ({
  sub,
  permissions = [],
  profile = {},
  deployed = false,
}: SessionCookieOptions) => {
  const { issueToken } = getTestContext();
  const claims = permissions === null ? { sub } : { sub, permissions };
  const accessToken = issueToken(claims);
  const idToken = issueToken({ ...claims, ...profile, aud: process.env.AUTH0_CLIENT_ID });
  const prefix = deployed ? "__Host-" : "";
  return `${prefix}id_token=${idToken}; ${prefix}access_token=${accessToken}`;
};

/**
 * Session cookies plus the same-origin `Origin` a browser sends with the
 * admin's own requests; cookie-authenticated POST/PUT need it (CSRF check).
 */
export const sessionHeaders = (options: SessionCookieOptions, origin = TEST_ORIGIN) => ({
  Cookie: sessionCookie(options),
  Origin: origin,
});

/**
 * {@link sessionHeaders} for an admin (`auth0|test-admin` with `access:admin`,
 * unless `options` say otherwise), after clearing the in-isolate Auth0
 * permission cache so the request is checked afresh.
 */
export const adminSessionHeaders = (options: Partial<SessionCookieOptions> = {}) => {
  __adminRoleTestUtils.clearPermissionCache();
  return sessionHeaders({
    sub: "auth0|test-admin",
    permissions: ["access:admin"],
    profile: { email: "admin@example.com", name: "Test Admin" },
    ...options,
  });
};
