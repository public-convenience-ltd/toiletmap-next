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
  as anonymous.
- **Permissions** come from the token's `permissions` claim. The only one the code checks is
  `access:admin` (`src/common/permissions.ts`).

## Server middleware

`src/auth/middleware.ts`:

| Middleware | No credentials | Used on |
| --- | --- | --- |
| `optionalAuth` | Carries on as anonymous | `/api/*`, `GET /` |
| `requireAuth` | 401 | Admin-internal API calls |
| `requireAdminAuth` | 302 to `/admin/login` | `/admin/*` |

The resolver (`src/auth/auth-context.ts`) tries the bearer header first, then the session
cookies. Writes are never refused for lack of sign-in: anonymous writes are queued. A bearer
token that fails to verify is different: it is answered 401, never treated as anonymous. See
[write safety](write-safety.md).

**Session cookies** (`src/auth/session.ts`): `access_token` is the only credential. `id_token`
only supplies `name`, `nickname` and `email`, after it is verified and only when its `sub`
matches. A session whose access token fails to verify is cleared. The old `user_info` cookie
is never read and is deleted at sign-in.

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
3. `GET /admin/logout` clears the cookies. It needs a session.

## Admin access

Every `/admin` page needs `access:admin` in the token **and** confirmed now by the Auth0
Management API (`checkAdminAccess`, applied by `requireAdminRole`). The user must also not be
blocked. Answers are cached per user for `MANAGEMENT_CACHE_TTL_MS` (60 s,
`src/auth/auth0-lookups.ts`), and during an Auth0 outage the last good answer
is used for `PERMISSION_GRACE_MS`. Otherwise the page is a 403. When Auth0
confirms the user is not an admin, or is blocked, the page says "Admin access required" and
the session is cleared. When Auth0 could not be asked (no Management credentials) or did not
answer, the page says admin access could not be checked and what to do, and the session is
kept. Without a custom page the JSON message is "Forbidden: Admin access could not be
confirmed". Previews get their Management credentials from GitHub secrets
([deployment](deployment.md#previews)).

Two exceptions trust the token's claim alone. One is local development
(`ENVIRONMENT=development` without Management credentials). The other is a machine-to-machine
token.

`isConfirmedAdmin` makes the same check for admin extras on public routes (contributor names
in reports, skipping the heavy-read limit, admin-only write fields).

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

The client worker runs its own authorization-code flow with the client secret, `state` and
`nonce` (`apps/toiletmap-client/src/pages/auth/`): `/auth/login?returnTo=<path>`,
`/auth/callback`, `/auth/logout`. It sets httpOnly `access_token` and `id_token` cookies and
a readable `signed_in=1` flag. The proxy attaches the access token to API writes. Error pages
and `returnTo` rules: [client security](../apps/toiletmap-client/docs/security.md#sign-in-returnto-and-error-pages).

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
  http://127.0.0.1:44555 (`apps/toiletmap-server/test/integration/utils/auth-server.ts`), or
  reuses one already running there. Its login page has
  "Continue as Test User" and lets you edit the claims. Keys are at
  `/.well-known/jwks.json` and change on every start, so restarting it signs everyone out.
- `env.development` in the server's `wrangler.jsonc` already points at the mock. The client
  needs `.dev.vars` copied from `.dev.vars.example`; `pnpm bootstrap` does it (see the
  [README](../README.md#run-it-locally)).
- A bearer token for curl: `pnpm -s --filter toiletmap-server token:issue`. It is the mock
  "Test User" token, which carries `access:admin`.
- Real Auth0 locally: put the values in the server's `.dev.vars`. Wrangler reads `.dev.vars`
  and ignores `.env` when both exist.
- Tests start their own mock on a random port and issue tokens with
  `getTestContext().issueToken()`. See [testing](testing.md).
