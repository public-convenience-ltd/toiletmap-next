# Architecture

How the parts of the Toilet Map fit together. Each section names the code it describes, so
check there when in doubt.

## System

```mermaid
flowchart LR
  browser["Browser"]
  app["Flutter app and<br/>legacy GraphQL callers"]
  admins["Admin browser"]
  cron["Cron 00:17 UTC<br/>(production only)"]

  subgraph client["toiletmap-client worker (Astro)"]
    pages["Pages and islands"]
    proxy["/api/* proxy"]
    datasetRoute["/dataset/*"]
    cms["/cms and /api/cms-oauth/*"]
  end

  subgraph server["toiletmap-server worker (Hono)"]
    rest["/api/loos, /api/areas,<br/>/api/feedback, /api/geocode"]
    graphql["/api/graphql (frozen)"]
    adminUi["/admin"]
    exportJob["scheduled(): dataset export,<br/>retention purge"]
  end

  db[("Postgres + PostGIS<br/>(Supabase)")]
  r2[("R2 EXPORTS")]
  kv[("KV SETTINGS<br/>write_mode")]
  auth0["Auth0"]
  geocoders["postcodes.io<br/>Nominatim"]
  slack["Slack webhook<br/>(optional)"]
  github["GitHub OAuth"]
  plausible["Plausible<br/>(optional)"]

  browser --> pages
  browser --> proxy
  browser --> datasetRoute
  browser --> cms
  app -- "/api and /api/ (GraphQL), /api/feedback" --> proxy
  proxy -- "service binding API<br/>(else PUBLIC_API_URL)" --> rest
  proxy -- "/api, /api/ only" --> graphql
  pages -- "SSR fetches" --> rest
  admins --> adminUi
  admins -- "admin islands: /api/loos" --> rest
  cron --> exportJob

  rest --> db
  graphql --> db
  adminUi --> db
  exportJob --> db
  exportJob -- write --> r2
  datasetRoute -- read --> r2
  rest -- "read write_mode" --> kv
  adminUi -- "read write_mode" --> kv
  server -- "JWKS, /userinfo,<br/>Management API" --> auth0
  pages -- "sign-in (code flow)" --> auth0
  rest --> geocoders
  rest --> slack
  cms --> github
  pages -- "/js/p.js, /api/event" --> plausible
```

- The public site's browser never calls the server directly. It calls the client's
  same-origin `/api/*` proxy (`apps/toiletmap-client/src/server/proxy.ts`). See
  [client security](../apps/toiletmap-client/docs/security.md#api-proxy).
- Admin pages are served by the server itself, so the admin browser calls it directly.
- The server's database connection goes through Hyperdrive (see
  [Database connection](#database-connection)).
- The server has no `/auth/*` routes. Website sign-in lives in the client; admin sign-in is
  `/admin/login`.

## Bindings

| Binding | Worker | Environments | Purpose |
| --- | --- | --- | --- |
| `HYPERDRIVE` | server | production, preview (own id; preview's points at the staging database) | Database connection |
| `TEST_HYPERDRIVE` | server | development | Local database (`localConnectionString`) |
| `SETTINGS` (KV) | server | production, development | `write_mode` kill switch. Previews have none, so they are `open`. |
| `EXPORTS` (R2) | both | production only | Dataset files. The server writes, the client reads. |
| `ASSETS` | both | all | Static files. Server: the built admin islands in `public/admin/`. |
| `RATE_LIMIT_*` | server | all | See [rate limiting](../apps/toiletmap-server/docs/operations/rate-limiting.md). |
| `API` (service) | client | production only | The server. Elsewhere the client uses `PUBLIC_API_URL`. |
| `CMS_OAUTH_RATE_LIMIT` | client | production, preview | Per-IP limit on CMS sign-in. |

Development binds the rate limiters with very high limits. Bindings and vars are set per
environment in each `wrangler.jsonc`; the server sets none at the top level.

## Server request pipeline

Order of `app.use` and `app.route` in `apps/toiletmap-server/src/app.ts`:

1. Request logger (skips `/health*`).
2. `services`: builds the Prisma client and services for the request (skips `/health*`).
3. Legacy GraphQL CORS on `/api/graphql`.
4. Security headers and CORS. Site CORS is left off `/admin` and the GraphQL path.
5. CSRF: a cookie-authenticated non-GET request under `/admin` or `/api` must be same-origin
   (`src/middleware/csrf.ts`).
6. Admin rate limit on `/admin/*`.
7. Routes: `/health`, `/`, `/admin`, `/api/docs`.
8. Read rate limit on `/api/*`.
9. Legacy GraphQL router. It is mounted before auth, so it never sees the caller.
10. `optionalAuth` on `/api/*`.
11. `/api/loos`, `/api/areas`, `/api/feedback`, `/api/geocode`.
12. `notFound` (404 JSON) and `onError`.

Inside a route: `validate()` for params, query and body, then the service call. Loo writes
add the kill-switch gate, write limiters and guards: see [write safety](write-safety.md).
Services return response objects; the mappers in `src/services/loo/mappers.ts` run inside
them.

## Read caching

| Route | Browser | Edge cache | Validators |
| --- | --- | --- | --- |
| `GET /api/loos/dump` | `DUMP_CACHE_CONTROL` | Yes, keyed by dataset version | ETag = dataset version; 304 |
| `GET /api/loos/updates` | `no-store` | No | None |
| `GET /api/loos/geohash/:prefix` | Only over 100 results: 1 h for the shortest prefix, else 5 min | Same | None |
| `GET /api/loos/proximity` | 60 s | Yes | None |
| `GET /api/loos/:id` | `private`, revalidate | No | Per-record ETag; 304 |
| `GET /api/loos?ids=` | `private`, 60 s | No | None |
| `GET /api/graphql?query=` | 60 s on success | Yes, keyed by the parsed operation | None |
| `GET /api/geocode` | `GEOCODE_CACHE_CONTROL` | Yes | None |

Constants are in `src/utils/http-cache.ts`, `src/routes/loos/index.ts` and
`src/routes/geocode/index.ts`. The edge cache is `caches.default` (`src/middleware/cache.ts`).
It only works on a custom domain: on `workers.dev` it stores nothing.

In-isolate caches: JWKS for 10 minutes with a stale fallback (`packages/auth/src/verify.ts`),
`/userinfo` answers (`src/auth/userinfo.ts`), Management API answers
(`src/auth/auth0-lookups.ts`), `write_mode` (`src/services/write-mode.ts`) and the
readiness check (`src/services/health/readiness.ts`).

## Data model

Tables (schema in `prisma/schema.prisma`, history in `supabase/migrations/`):

| Table | Holds |
| --- | --- |
| `public.toilets` | One row per toilet. |
| `public.areas` | Administrative areas with PostGIS geometry. |
| `audit.record_version` | Every insert, update and delete on `toilets` (and `areas`). |
| `public.pending_change` | Writes queued for moderation. |
| `public.feedback` | Messages from the feedback form and the app. |

Facts that matter when you change them:

- **Ids** are 24 lower-case hex characters (`LOO_ID_PATTERN` in `src/common/constants.ts`).
- **Location**: `geography` is the source. `geohash` and `location` (GeoJSON) are generated
  columns. Triggers `loo_area_trigger_insert` and `_update` set `area_id` from the area that
  contains the point.
- **Geohash queries** are case-sensitive prefix matches. The shortest prefix is
  `MIN_GEOHASH_PREFIX_LENGTH`.
- **Proximity** uses `ST_DistanceSphere` (`src/services/loo/sql.ts`). There is no GIST index.
- **Removal** is a soft delete: `active = false`, with `removal_category`, `removal_reason` and
  `duplicate_of`. Most queries filter on `active`. `removal_reason` is admin-only (see
  AGENTS.md).
- **Opening times**: 7 entries, Monday first. `null` means unknown and `[]` closed. An equal
  pair, or `00:00`–`24:00`, means 24 hours. Overnight ranges are allowed.
  Rules: `packages/opening-hours`.
- **History**: trigger `audit_i_u_d` writes `audit.record_version` with the full `record` and
  `old_record`. Its `auth_uid` column is unused.
- **Retention**: `scheduled()` also runs the purge in `src/services/retention.ts`, which
  clears old `pending_change.ip` values and deletes old rejected changes and feedback. History
  is kept.
- **Attribution**: the private column `toilets.updated_by_sub` holds the Auth0 sub of the last
  writer. Trigger `toilets_set_updated_by_sub` copies it from the setting
  `toiletmap.actor_sub`, which `src/services/loo/persistence.ts` sets with
  `set_config(..., true)` inside the write transaction. The column is left out of the Prisma
  model so no read can return it. Public contributor names are in `toilets.contributors`.

## Database connection

- `src/middleware/services.ts` takes `HYPERDRIVE ?? TEST_HYPERDRIVE` and builds a new Prisma
  client per request. `src/routes/areas/index.ts` builds its own.
- Local `wrangler dev` connects as `toiletmap_web`, the least-privilege role the deployed
  workers use. `test/integration/db-grants.spec.ts` checks its grants. Tests connect as
  `postgres` (`test/integration/utils/env.ts`).
- Override the local URL with `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_TEST_HYPERDRIVE`.
- Hyperdrive pools connections per transaction. Session state does not survive between
  transactions, so anything that must reach a trigger is set transaction-local. That is why
  `actor_sub` uses `set_config(..., true)`.
- Each Hyperdrive config holds its own origin credentials. Production's points at the
  production database and connects as `toiletmap_web`; preview's (`76495702…` in
  `wrangler.jsonc`) points at the staging database. To rotate a password, update the
  Hyperdrive config in Cloudflare. Neither config is in this repository.
- Query caching is turned off in both Hyperdrive configs, so every read sees the latest
  write. Keep it off: with caching on, the dataset version (the `/dump` ETag), the `/updates`
  cursor and the readiness check could be up to 60 s stale.

## Prisma

There are two generated clients, both gitignored and built by `pnpm prisma:generate`:
`src/generated/prisma` (Workers) and `test/integration/generated/client` (Node, for tests).
Get the client and the `Prisma` namespace from `src/prisma.ts`. It loads the Node client under
Vitest and the Workers client otherwise. Type-only imports from `src/generated/prisma/client`
are fine.

Migrations are SQL files in `supabase/migrations/`. Never use `prisma migrate`.

## Admin

`/admin` is server-rendered with `hono/jsx`. Interactive parts are `hono/jsx/dom` islands
(`*.client.tsx`), bundled by `vite.config.client.ts` into `public/admin/` and served from
`ASSETS`. Every page needs a session with `access:admin`, confirmed live through the Auth0
Management API (`src/auth/access.ts`). Local development without Management
credentials trusts the token alone; see [admin access](auth.md#admin-access). The routes are
in `src/admin/index.tsx`.

The admin looks like the site. `src/admin/styles.ts` imports the design system's
`stylesheet.css` and `src/admin/styles/admin.css` (the admin's page layout: design tokens,
plus a few fixed sizes named once in its `:root`); Vite builds both into
`public/admin/styles.css`. The design system's components are
Preact, so `src/admin/components/ds.tsx` copies the markup of the ones the admin uses (Button,
Badge, Tag, Notice, Icon, fields, Center, Stack) in Hono JSX, for pages and islands alike.
`test/unit/admin-ds.test.ts` renders each copy, and reads every literal `class="..."` in the
admin's source, and fails on a class the stylesheets do not define. Icons come from the site's
sprite: the Vite build copies `apps/toiletmap-client/public/sprites/solid.svg` and the site's
logo into `public/admin/`, and a change to either redeploys the server.
Pages have no `<style>` blocks and use no icon font or CDN.

The admin has no forms for toilets. Admins add, edit, remove and restore toilets on the public
site, with the same flow as everyone else. The toilet page links to the site's
`/loos/<id>/edit`, `/loos/<id>`, and `/loos/<id>/remove` or `/loos/<id>?restore=1`; the toilet
list links to `/loos/add`. The links open in a new tab. `siteUrl()`
(`src/admin/utils/site-url.ts`) builds them from the server var `PUBLIC_SITE_URL`, the site's
origin: `http://localhost:4321` in development and the client's workers.dev URL in production
until cutover (`wrangler.jsonc`). A preview server gets its own branch's client
(`https://<branch>-toiletmap-client.gbtoiletmap.workers.dev`) from `deploy-preview.yml`, so it
never links to the production site. When it is unset or not an http(s) URL, the links are
hidden. The old `/admin/loos/create` and `/admin/loos/<id>/edit` URLs redirect to the site (to
`/admin/loos` without the var). The two workers keep separate sessions, so an admin may need to
sign in on the site too.

`/admin` opens on the Overview (`src/admin/pages/insights/`): what needs doing (changes waiting,
feedback in the last 30 days), map health (shares of active toilets), activity in the last 30
days against the 30 before (from `toilets.created_at`, `audit.record_version` and
`pending_change.reviewed_at`) and the 10 areas with the most toilets that may be out of date
(neither verified nor updated in 2 years), each linking to
`/admin/loos?status=active&area=…&sortBy=updated_at&sortOrder=asc` (least recently updated first).
`InsightsService` (`src/services/insights/`) runs five aggregate queries in one transaction;
the audit one is bounded by the BRIN index on `ts`. It reads no per-person data, and
`test/integration/insights.spec.ts` checks none reaches the page. There is no per-contributor
view: to find what one person did, use the SQL in the
[erase](runbooks/erase-contributor.md) and [revert](runbooks/revert-by-account.md) runbooks.

## Errors

- `validate()` (`src/common/validator.ts`) answers 400 `{message, issues}`, where `issues` is
  Zod's formatted error. This is the same in every environment.
- Anything thrown reaches `app.onError`: a 500 with a generic body, unless
  `ENVIRONMENT=development` (`src/utils/environment.ts`; unset counts as public). It logs
  "Unhandled error" with method, path, the error and `signedIn`.
- `/health/ready` sanitises its database error (`src/utils/error-sanitizer.ts`).

## Client in brief

Astro on Workers with `output: "server"`. Content pages, posts, RSS and the 500 page are
prerendered. The map, forms and panels are Preact islands (`client:load`, `client:only`).
Islands get no env: the worker reads env server-side through `cloudflare:workers`. See the
[client README](../apps/toiletmap-client/README.md).

## Where code lives

Server (`apps/toiletmap-server`):

| Path | What |
| --- | --- |
| `src/app.ts`, `src/index.ts` | App setup; Worker `fetch` and `scheduled` |
| `src/routes/` | Route handlers and Zod schemas, one folder per area |
| `src/services/` | Business logic and SQL: loos, pending changes, export, geocoding, and more |
| `src/middleware/` | Rate limits, CSRF, headers, cache, kill switch, the admin gate |
| `src/auth/` | Request auth, session cookies, userinfo, and who can do what (`access.ts`) |
| `src/admin/` | Admin pages and islands |
| `src/common/`, `src/utils/` | Constants, schemas, validator, logger, helpers |
| `src/docs/` | OpenAPI document and Swagger UI |
| `test/unit/`, `test/admin/`, `test/integration/` | Tests; see [testing](testing.md) |
| `test/fixtures/` | Legacy GraphQL and dataset export fixtures (do not edit) |

Client (`apps/toiletmap-client/src`): see the folder map in the
[client README](../apps/toiletmap-client/README.md#folders).
