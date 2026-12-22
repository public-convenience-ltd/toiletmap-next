# Authentication

Auth0 issues every token. Both workers verify them with `packages/auth` (`@toiletmap/auth`).
Server paths below are under `apps/toiletmap-server/`. The rules for direct writes and
admin access are in `src/auth/access.ts`, under a "Who can do what" table; the Auth0 lookups
and their caches are in `src/auth/auth0-lookups.ts`.

## Tokens

- **Bearer tokens**: `Authorization: Bearer <JWT>`, RS256, signed by Auth0. Verified by
  `authenticateToken` in `packages/auth/src/verify.ts` (`hono/jwt`). It checks the signature,
  `exp`, `iss` and `aud`. `aud` may be a string or an array.
- **Signing keys (JWKS)** are cached per isolate for 10 minutes (`JWKS_TTL_MS`). A refetch
  waits at least `JWKS_REFETCH_COOLDOWN_MS`. If Auth0 cannot be reached, stale keys are used
  for up to `JWKS_STALE_MAX_MS`. With no keys at all, `optionalAuth` routes treat the caller
  as anonymous and note that credentials went unchecked (`unverifiedCredentials`): an add,
  edit, report or restore then answers 503 `sign_in_unavailable`.
- **Every request to Auth0** (signing keys, `/userinfo`, the Management API and both
  callbacks' token exchange) gives up after `AUTH0_TIMEOUT_MS`
  (`packages/auth/src/fetch-timeout.ts`), reading the body included. A timeout counts as
  Auth0 not answering: the fallbacks on this page run, and a callback shows its sign-in error.
- **Permissions** come from the token's `permissions` claim. The only one the code checks is
  `access:admin` (`src/common/permissions.ts`). The site reads it, unverified, only to show its
  menu's "Admin" link.

## Server middleware

`src/auth/middleware.ts`:

| Middleware | No credentials | Used on |
| --- | --- | --- |
| `optionalAuth` | Carries on as anonymous | `/api/*` |
| `requireAdminAuth` | 302 to `/admin/login` | `/admin/*` |

The resolver (`src/auth/auth-context.ts`) tries the bearer header first, then the session
cookies. An add, edit, report or restore needs an account: without one it is answered 401
`sign_in_required`. Verify and feedback never need one. A bearer token that fails to verify is
answered 401, never treated as anonymous. See
[write safety](write-safety.md#an-account-is-needed).

**Session cookies** (`src/auth/session.ts`): `access_token` is the only credential. `id_token`
only supplies `name`, `nickname` and `email`, after it is verified and only when its `sub`
matches. A session whose access token fails to verify is cleared, and an add, edit, report or
restore in it is refused with 401 `session_expired`.

**Cookie names**: outside local development every sign-in cookie of both workers, the
short-lived `state` and `nonce` ones included, is named `__Host-<name>`, and only that name is
read. Browsers accept such a cookie only from the exact host, over HTTPS, so another subdomain
cannot plant a session. These docs leave the prefix out. `http://localhost` cannot use it and
keeps the plain names. The server decides by `ENVIRONMENT` (`hostCookieName` in
`src/auth/session.ts`), the site by whether it is a build or `astro dev` (`hostCookieName` in
`apps/toiletmap-client/src/utils/session.ts`). Signing out clears both names.

**CSRF**: a cookie-authenticated request under `/admin` or `/api` that is not GET, HEAD or
OPTIONS must come from the same origin (`src/middleware/csrf.ts`). Bearer and anonymous
requests are not affected.

## Admin sign-in

`src/admin/auth.ts`, rate-limited by `RATE_LIMIT_AUTH`:

1. `GET /admin/login` redirects to Auth0's `/authorize` with `state` and `nonce` cookies.
   The redirect URI is `<request origin>/admin/callback`.
2. `GET /admin/callback` checks `state` and the nonce cookie (400 when wrong or missing).
   It exchanges the code, reads the response with `auth0TokenResponseSchema`
   (`@toiletmap/auth/token-response`, which both callbacks use), and verifies the id_token,
   its nonce and the access token (401 for any of these).
   Both tokens must name the same `sub` (401). Only then does it set the cookies.
3. `GET /admin/logout` (it needs a session) clears the cookies and redirects to `/admin/signed-out`, a page that needs none; the Auth0 session is left as it is.

## Admin access

Every `/admin` page needs `access:admin` in the token **and** confirmed now by the Auth0
Management API (`checkAdminAccess`, applied by `requireAdminRole`), and the user must not be
blocked. Answers are cached per user for `MANAGEMENT_CACHE_TTL_MS` (60 s,
`src/auth/auth0-lookups.ts`).

| Auth0 says | Page | Session |
| --- | --- | --- |
| Admin, not blocked | Opens | Kept |
| Not an admin, or blocked | 403 "Admin access required" | Cleared |
| Nothing: no Management credentials, or no answer | 403 saying access could not be checked, and what to do. In an outage the last good answer counts for `PERMISSION_GRACE_MS` first. | Kept |

Without a custom page the JSON message is "Forbidden: Admin role required" or "Forbidden:
Admin access could not be confirmed". Previews get their Management credentials from GitHub
secrets ([deployment](deployment.md#previews)).

Two exceptions trust the token's claim alone. One is local development
(`ENVIRONMENT=development` without Management credentials). The other is a machine-to-machine
token.

`isConfirmedAdmin` makes the same check for admin extras on public routes (contributor names
in reports, skipping the heavy-read limit, admin-only write fields, and the large-move,
daily-cap and queue-mode exemptions of [write safety](write-safety.md)).

There is no user administration page. Admin access and blocking are managed in the Auth0
dashboard, and the server only reads them:

- **Grant admin**: User Management → Users → the user → **Permissions** → Assign permissions →
  API `https://www.toiletmap.org.uk/api` → `access:admin`.
- **Revoke admin**: delete that permission there. If the Permissions tab shows it as inherited
  from a role, remove that role on the user's **Roles** tab instead. The server reads both
  direct and role-granted permissions, so anyone holding a role with `access:admin` is an
  admin.
- **Stop someone editing**: block the user. Their writes are then queued for moderation, and
  a blocked admin loses `/admin`.

A revoke or block takes effect within `MANAGEMENT_CACHE_TTL_MS` (60 s), when the cached answer
expires. A grant takes
effect when the user next signs in, because `access:admin` must also be in their token.

The Management API client (`Auth0ManagementClient`, `src/services/auth0/management.ts`) is
read-only. It calls only `GET /api/v2/users/{id}` (block status) and
`GET /api/v2/users/{id}/permissions`, so its machine-to-machine application needs only the
`read:users` scope. Grant it nothing else, in particular not `update:users`.

## Website sign-in

The client worker runs its own authorization-code flow with the client secret
(`apps/toiletmap-client/src/pages/auth/`), and its proxy turns the session cookie into a bearer
token for writes. Reads through the proxy go without one; the worker itself sends it on
`GET /api/loos/write-access` and `GET /api/contributions`
([client security](../apps/toiletmap-client/docs/security.md#api-proxy)).

```mermaid
sequenceDiagram
  participant B as Browser
  participant C as Site worker
  participant A as Auth0
  participant S as Server worker
  B->>C: GET /auth/login?returnTo=path
  C-->>B: Redirect to Auth0, with state and nonce cookies
  B->>A: Sign in
  A-->>B: Redirect to /auth/callback with a code
  B->>C: GET /auth/callback
  C->>A: Exchange the code, with the client secret
  C-->>B: httpOnly access_token cookie, readable signed_in=1 (and admin_link=1 with access:admin)
  B->>C: PUT /api/loos/:id with cookies, from the same origin
  C->>S: The same request with a Bearer token, and no cookies
  S->>A: Signing keys, and whether the user is blocked (both cached)
  S-->>C: 200 written, or 202 queued
  C-->>B: The response
```

`/admin` signs in the same way on the server itself ([admin sign-in](#admin-sign-in)), with its
own cookies, which the server reads directly. The site's menu links admins to it through the
site's `/admin`, which redirects to the server's. `/auth/logout` clears the site's cookies and
the Auth0 session. Error pages and `returnTo` rules: [client security](../apps/toiletmap-client/docs/security.md#sign-in-returnto-and-error-pages).

## Environment variables

Server values are in `env.<name>.vars` of `apps/toiletmap-server/wrangler.jsonc`, client
values in `apps/toiletmap-client/wrangler.jsonc`. Secrets are set with `wrangler secret put`.

| Name | Worker | Notes |
| --- | --- | --- |
| `AUTH0_ISSUER_BASE_URL` | both | Must end with `/`: the code appends `authorize`, `oauth/token`. |
| `AUTH0_AUDIENCE` | both | The API audience. |
| `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET` | both | Secrets in production and previews. |
| `AUTH0_SCOPE` | both | Does not include `access:admin`. |
| `AUTH0_PROFILE_KEY` | server | Top-level claim whose `nickname` is the contributor name. Production: `https://toiletmap.org.uk/profile`. |
| `AUTH0_MANAGEMENT_CLIENT_ID`, `AUTH0_MANAGEMENT_CLIENT_SECRET` | server | Secrets. The Management API app for block-status and permission lookups (`read:users` only, see [admin access](#admin-access)). Required outside development; see [write safety](write-safety.md#who-writes-directly). Previews get them from the `PREVIEW_AUTH0_MANAGEMENT_*` GitHub secrets ([deployment](deployment.md#previews)). |
| `AUTH0_MANAGEMENT_AUDIENCE` | server | Optional. Defaults to `<issuer>api/v2/`. |
| `AUTH0_REDIRECT_URI` | server | Not used for sign-in. Its origin is the admin link in Slack messages (`adminOriginFromEnv`). |

## Local development

- `pnpm dev` (at the root, or in the server or the client) starts a mock Auth0 on
  http://127.0.0.1:44555 (`apps/toiletmap-server/scripts/start-auth-server.ts`), or reuses
  one already running there. Its routes and login page are in
  `test/integration/utils/auth-server.ts`. It serves only what the workers and tests call, and
  like Auth0 it exchanges a code once, for the client and `redirect_uri` that asked for it.
- Both workers' `env.development` in `wrangler.jsonc` point at it, so nothing needs copying.
  `astro dev`, however it is started, uses that environment: `astro.config.ts` sets
  `CLOUDFLARE_ENV=development` when nothing else chose one. A client `.dev.vars` copied from the
  old `.dev.vars.example` is no longer needed: delete it.
- Sign in at http://localhost:4321/auth/login (site) or http://localhost:8787/admin.
  "Continue as Test User" is an admin (`access:admin`, so the site's menu has "Admin"),
  "Sign in as Test Contributor" has no permissions, and "Someone else" signs in any name and email (the subject comes from the
  email), with `access:admin` if ticked. Locally the development config trusts the
  token's permissions (see [admin access](#admin-access)); a blocked user cannot be tried.
- The workers share cookies on `localhost` (cookies ignore the port), so signing in on the site
  signs you in to `/admin` too, and signing out of the site signs you out of both. `/admin`'s own sign-in and sign-out, and the 403 that clears a
  non-admin's session there, do not touch the site's `signed_in` and `admin_link` flags, so the
  site's header can say "Sign out" with no session until you sign in or out on the site.
- The mock keeps its signing key in the server's node_modules/.cache/mock-auth folder (never
  committed), so restarts keep sessions. Delete it and restart `pnpm dev` to sign everyone out.
- A bearer token for curl: `pnpm -s --filter toiletmap-server token:issue`. It is the mock
  "Test User" token, which carries `access:admin`.
- Real Auth0 locally: put its values in `.dev.vars` (server or client); `.dev.vars` overrides
  `env.development`. With a server `.dev.vars`, Wrangler ignores the server's `.env`.
- The server's integration tests start their own mock on a random port with a new key and
  issue tokens with `getTestContext().issueToken()` (see [testing](testing.md)). Playwright runs
  `pnpm auth:server`, so locally it keeps the key too.
