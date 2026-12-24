# Architecture

How the parts of the Toilet Map fit together. Each section names the code it describes, so
check there when in doubt.

## In one minute

The Toilet Map is two Cloudflare Workers and one Postgres database.

- **`toiletmap-client`** (Astro and Preact, `apps/toiletmap-client`) is the website. It renders
  the pages, signs people in, and forwards the API calls the site needs (`/api/loos…`,
  `/api/feedback`, `/api/geocode`, and `/api` as legacy GraphQL) to the server through a
  same-origin proxy. It also serves the downloadable dataset and the CMS.
- **`toiletmap-server`** (Hono, `apps/toiletmap-server`) owns the data. It is the REST API,
  the frozen legacy GraphQL endpoint, the `/admin` pages, and the daily dataset export and
  retention step.
- **Postgres with PostGIS** (its extension for maps and distances; hosted by Supabase) holds
  the toilets, their edit history and the changes waiting for review. The server connects to it
  through Hyperdrive (Cloudflare's connection pool). Until the cutover the legacy site uses
  the same database.
- **Auth0** signs people in. Each worker has its own sign-in and its own session cookies.

```mermaid
flowchart LR
  B["Browser<br/>(map data in IndexedDB)"] --> C
  F["Flutter app and<br/>legacy API callers"] -- "after cutover" --> C
  F -. "until cutover" .-> L["Legacy site<br/>www.toiletmap.org.uk"]
  A["Admin browser"] --> S
  Cron["Daily cron<br/>(production)"] --> S
  C["toiletmap-client worker<br/>pages, /api proxy, sign-in, /dataset, /cms"]
  S["toiletmap-server worker<br/>REST API, legacy GraphQL, /admin,<br/>daily export and retention"]
  C -- "service binding in production<br/>(elsewhere HTTP)" --> S
  S --> H["Hyperdrive"] --> DB[("Postgres + PostGIS<br/>(Supabase)")]
  L -. "until cutover" .-> DB
  LB["Browser on the legacy site's map"] -. "until cutover:<br/>/api/loos/geohash" .-> S
  S -- "writes" --> R2[("R2: dataset files")]
  C -- "reads" --> R2
  S -- "reads" --> KV[("KV: write_mode")]
  C --> Auth0
  S --> Auth0
```

Other services, none of them on the main path:

| Service | Called by | For |
| --- | --- | --- |
| postcodes.io, Nominatim | server (`/api/geocode`) | Place and postcode search |
| Slack webhook (optional) | server | Moderation alerts and a daily summary, counts only ([alerts](write-safety.md#alerts)) |
| GitHub OAuth | client (`/api/cms-oauth/*`) | Signing editors in to the CMS |
| Plausible (optional, off unless `PLAUSIBLE_DOMAIN` is set) | client | Page-view analytics |
| OpenStreetMap tiles | browser (map, location picker) | Map images |
| Cloudflare Turnstile (optional, off unless `TURNSTILE_SECRET_KEY` is set) | server (`POST /api/feedback`) | Bot check on feedback |

Words used below:

- A **loo** is a toilet, in the code and the API. A **sub** is Auth0's id for a user.
- An **island** is a Preact component that runs in the browser on an otherwise
  server-rendered page.
- An **isolate** is one running copy of a worker. Its memory is not shared with other copies
  and can vanish at any time.
- The **edge cache** is Cloudflare's shared HTTP cache (`caches.default`).
- A **service binding** lets the client worker call the server worker inside Cloudflare,
  without a public request.
- A **direct** write changes `toilets` at once; a **queued** one becomes a `pending_change`
  row for a moderator. The **kill switch** is the `write_mode` value in KV, which can hold or
  stop writes ([write safety](write-safety.md#kill-switch)).
- A **geohash** is a base32 name for a grid cell. Each extra character names a smaller cell
  inside it, so a prefix matches every toilet in a larger cell.
- A **map tuple** is `[id, geohash, filterMask]`. The mask has one bit for each filter feature
  that is true (`FILTER_BITS` in `packages/api-contract/src/limits.ts`). The site offers each
  as a filter but `AUTOMATIC`, which it does not show anywhere (`FILTER_KEYS` in
  `apps/toiletmap-client/src/types/filters.ts`).
- The **legacy site** is the earlier Next.js site at www.toiletmap.org.uk, in another
  repository. It shares the production database until the **cutover** moves its domain here.
- A **machine-to-machine token** is one an Auth0 application gets with its own client secret,
  with no user behind it.

## How a request flows

### Opening the map

```mermaid
sequenceDiagram
  participant M as Map island
  participant I as IndexedDB
  participant S as Server, via the /api proxy
  participant T as Other tabs
  M->>I: Read the saved dataset and cursor
  alt Nothing saved
    M->>S: GET /api/loos/dump
    S-->>M: Every active toilet as a tuple, and a cursor
    M->>I: Save them
  end
  loop At once, then every POLL_INTERVAL_MS, when the tab is shown and when back online
    M->>S: GET /api/loos/updates?since=cursor
    S-->>M: Changed tuples, removed ids, next cursor
    M->>I: Merge and save
    M-->>T: The change, over a BroadcastChannel
  end
  M->>S: GET /api/loos/:id on a click, with If-None-Match
  S-->>M: The details, or 304
  M->>I: Save the details
  Note over M,I: Offline or failed: the saved details, else a basic panel from the tuple
```

1. The client worker renders the page. The map is an island.
2. The island shows the dataset it saved on the last visit, if any. Otherwise it fetches the
   dump: every active toilet as a `[id, geohash, filterMask]` tuple, with an ETag and cached at
   the edge. Because the dump may come from a cache, `/updates` corrects it at once.
3. The cursor always comes from the server, which rewinds it by
   `SYNC_CURSOR_OVERLAP_SECONDS` so a slow transaction is never missed. A request that fails,
   or outlasts `SYNC_TIMEOUT_MS`, leaves the saved dataset on screen and backs off. With
   nothing saved, the map says the toilets couldn't be loaded, offers Retry, and tries again
   after `FIRST_LOAD_RETRY_MS`.
4. The whole dataset stays in the browser, so panning, clustering and filtering need no
   requests.
5. A `/loos/:id` page hands the island the toilet its server-side load found, which opens at
   once and is then checked with the API. Only a 404 counts as "not found". After any other
   failure, offline, or past `LOO_DETAIL_TIMEOUT_MS`, a toilet opened before opens from its
   saved details, saying when they were saved (up to `SAVED_LOO_DETAILS_LIMIT` are kept). Any
   other toilet opens a basic panel from its map tuple (features from the filter mask,
   directions from the geohash), which the details replace once they load. Without either, the
   map offers Retry.

Code: `apps/toiletmap-client/src/api/mapCache.ts` and `src/components/LooMap/useMapData.ts`,
and `src/api/loos.ts` and `src/api/savedLooDetails.ts` for step 5; the server side is
`getAllCompressed` and `getUpdates` in
`apps/toiletmap-server/src/services/loo/sync.ts`.

### Saving a change

1. The browser posts to the client's `/api/*` proxy
   (`apps/toiletmap-client/src/server/proxy.ts`). The proxy refuses a cross-site request and
   attaches the signed-in user's access token. See
   [client security](../apps/toiletmap-client/docs/security.md#api-proxy).
2. The server checks the kill switch, that the caller is signed in (an add, edit, report or
   restore needs an account: 401 otherwise), the rate limits, the input and the write guards.
3. It decides: a signed-in user who is not blocked writes directly. Otherwise the change is
   queued as a `pending_change` row and answered with 202: from a blocked or unconfirmed
   account or a machine-to-machine token without `access:admin`, a non-admin's move of more
   than `MAX_DIRECT_MOVE_METRES`, a removal, restore or move past the daily cap, and any
   non-admin's change in queue mode. See [who writes directly](write-safety.md#who-writes-directly).
4. A direct write updates `toilets`. Database triggers add the history row and record who
   wrote it. The response carries the toilet's new map tuple, which the browser patches into
   its saved dataset, so the change shows at once.
5. An admin approves or rejects queued changes at `/admin/pending`.

The rules are in [write safety](write-safety.md).

### Using the admin

The admin browser talks to the server directly: `/admin` is served by the server, with its
own sign-in (`/admin/login`) and cookies. Every page needs the `access:admin` permission,
checked with Auth0 and not just read from the token ([admin access](auth.md#admin-access)).

The server has no `/auth/*` routes. Website sign-in lives in the client.

## Environments

| | Development | Preview | Production |
| --- | --- | --- | --- |
| Runs | `pnpm dev` on your machine | Every pushed branch except `main`, `postgres-staging` and dependency updates | `main` |
| Site | `http://localhost:4321` | `<branch>-toiletmap-client.gbtoiletmap.workers.dev` | `toiletmap-client.gbtoiletmap.workers.dev` |
| Server | `http://localhost:8787` | `<branch>-toiletmap-server.gbtoiletmap.workers.dev` | `toiletmap-server.gbtoiletmap.workers.dev` |
| Database | Local Supabase | Staging | Production |
| Auth0 | Local mock server | Production's tenant | Production's tenant |
| Lacks | | Kill switch, dataset files, cron ([previews](deployment.md#previews)) | |

`ENVIRONMENT` names the environment in each worker. The server treats anything other than
`development` as public (`isPublicEnvironment` in `src/utils/environment.ts`).

**Until the cutover**, production runs on the `workers.dev` hosts above, and the legacy site
at www.toiletmap.org.uk still reads and writes the same production database.

**The legacy site's map also depends on this server.** Its pages call
`GET /api/loos/geohash/{geohash}?compressed=true` on `toiletmap-server.gbtoiletmap.workers.dev`
straight from the visitor's browser, and fall back to the legacy site's own GraphQL when that
fails. Nothing in this repository calls the route that way, so it can look unused. Keep it, and
the server's `workers.dev` address, until the legacy site is off. See the
[cutover checklist](runbooks/cutover-checklist.md).

## Bindings

| Binding | Worker | Environments | Purpose |
| --- | --- | --- | --- |
| `HYPERDRIVE` | server | production, preview (own id; preview's points at the staging database) | Database connection |
| `TEST_HYPERDRIVE` | server | development | Local database (`localConnectionString`) |
| `SETTINGS` (KV) | server | production, development | `write_mode` kill switch. Previews have none, so they are `open`. |
| `EXPORTS` (R2) | both | production only | Dataset files. The server writes, the client reads. |
| `ASSETS` | both | all | Static files. Server: the built admin islands in `public/admin/`. |
| `RATE_LIMIT_*` | server | all | See [rate limiting](../apps/toiletmap-server/docs/operations/rate-limiting.md). |
| `LEGACY_GRAPHQL_USAGE` (Analytics Engine) | server | production only | Legacy GraphQL request counts ([server README](../apps/toiletmap-server/README.md#legacy-graphql-compatibility-endpoint)). |
| `API` (service) | client | production only | The server. Elsewhere the client uses `PUBLIC_API_URL`. |
| `CMS_OAUTH_RATE_LIMIT` | client | production, preview | Per-IP limit on CMS sign-in. |

Development binds the rate limiters with very high limits. Bindings and vars are set per
environment in each `wrangler.jsonc`. At the top level the server sets only `assets`.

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
11. `/api/loos`, `/api/areas`, `/api/contributions`, `/api/feedback`, `/api/geocode`. Geocode
    first refuses callers other than the site's worker when `SITE_PROXY_SECRET` is set, then
    applies its per-IP limit, the edge cache and the Nominatim budget.
12. `notFound` (404 JSON) and `onError`. `/admin` has its own pages for both
    (`src/admin/index.tsx`).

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
| `GET /api/loos/search` | `SEARCH_CACHE_SECONDS`, anonymous callers only | Same | None |
| `GET /api/loos/statistics` | `STATISTICS_CACHE_SECONDS` | Yes | None |
| `GET /api/areas` | No cache headers | No | None |
| `GET /api/graphql?query=` | 60 s on success | Yes, keyed by the parsed operation | None |
| `GET /api/geocode` | `GEOCODE_CACHE_CONTROL` | Yes | None |
| `/admin/*`, `GET /api/loos/:id/reports` with contributor names, `GET /api/loos/write-access`, `GET /api/contributions` | `PERSONAL_CACHE_CONTROL` | No | None |
| `GET /`, `GET /health/ready` | `no-store` | No | None |

Constants are in `src/utils/http-cache.ts`, `src/routes/loos/index.ts` and
`src/routes/geocode/index.ts`. The edge cache is `caches.default` (`src/middleware/cache.ts`).
It is per Cloudflare location and works on `workers.dev` too, directly and through the
service binding. Routes that use `cacheResponse` answer with `X-Edge-Cache: hit` or `miss`
(`EDGE_CACHE_HEADER`), so two requests for one URL show whether it is storing anything.

In-isolate caches: JWKS for `JWKS_TTL_MS` (10 minutes) with a stale fallback
(`packages/auth/src/verify.ts`),
`/userinfo` answers (`src/auth/userinfo.ts`), Management API answers
(`src/auth/auth0-lookups.ts`), the Management API token
(`src/services/auth0/management.ts`), `write_mode` (`src/services/write-mode.ts`), geocoder
results (`src/services/geocode/geocode.ts`) and the readiness check
(`src/services/health/readiness.ts`). Each isolate has its own copy.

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
- **Geohash queries** are case-sensitive prefix matches. The REST route lower-cases the prefix
  first (`geohashParamSchema`); legacy GraphQL passes it through unchanged. The shortest REST
  prefix is `MIN_GEOHASH_PREFIX_LENGTH`.
- **Distance queries** (proximity, the review queue's nearby toilets, a repeated new-toilet
  save) filter with `ST_DWithin`, which uses the GiST index `idx_toilets_geography`. No index
  serves `ST_DistanceSphere`, so never filter on it alone.
- **Features** (`accessible`, `radar`, `baby_change` and the rest) are nullable booleans:
  `null` means unknown.
- **Removal** is a soft delete: `active = false`, with `removal_category`, `removal_reason` and
  `duplicate_of` (a foreign key to another toilet). Most queries filter on `active`.
- **Pending changes**: `type` is `create`, `update`, `remove` or `restore`, and `status` is
  `pending`, `approved` or `rejected` (both checked in the database). `loo_id` is null for a
  new toilet and has no foreign key; `payload` holds the change.
- **Opening times**: 7 entries, Monday first. `null` means unknown and `[]` closed. An equal
  pair, or `00:00`–`24:00`, means 24 hours. Overnight ranges are allowed.
  Rules: `packages/opening-hours`.
- **History**: trigger `audit_i_u_d` writes `audit.record_version` with the full `record` and
  `old_record`. Its `auth_uid` column is unused.
- **Attribution**: the private column `toilets.updated_by_sub` holds the Auth0 sub of the last
  writer. Trigger `toilets_set_updated_by_sub` copies it from the setting
  `toiletmap.actor_sub`, which `src/services/loo/persistence.ts` sets with
  `set_config(..., true)` inside the write transaction. The column is left out of the Prisma
  model so no read can return it. Public contributor names are in `toilets.contributors`.
- **Retention**: a queued change no longer stores the sender's IP. `scheduled()` clears those
  older rows still have, `PENDING_CHANGE_IP_DAYS` after the change was sent
  (`src/services/retention.ts`). Nothing else expires: feedback, rejected
  changes and history are kept.

## Database connection

- `src/middleware/services.ts` takes `HYPERDRIVE ?? TEST_HYPERDRIVE` and builds a new Prisma
  client per request. `/api/areas`, legacy GraphQL, the readiness check and the cron steps
  build their own (`src/with-prisma.ts` or `createPrismaClient`). The request's client is
  not disconnected, because work run after the response uses it. Workers closes the request's
  sockets itself. In Node tests, `createPrismaClient` closes idle connections after
  `TEST_IDLE_TIMEOUT_MS` instead, so a spec file stays within the database's connection slots.
- Local `wrangler dev` connects as `toiletmap_web`, the least-privilege role the deployed
  workers use. `test/integration/db-grants.spec.ts` checks its grants. Tests connect as
  `postgres` (`test/integration/utils/env.ts`).
- Hyperdrive pools connections per transaction. Session state does not survive between
  transactions, so anything that must reach a trigger is set transaction-local. That is why
  `actor_sub` uses `set_config(..., true)`.
- Hyperdrive reaches Postgres through Supabase's session pooler, which holds one Postgres
  connection for each client and refuses clients past its pool size (15 on 2026-12-22). Keep
  Hyperdrive's connection limit (10 on that date) below it, so migrations and the legacy site
  can still connect.
- Each Hyperdrive config holds its own origin credentials. Production's points at the
  production database and connects as `toiletmap_web`; preview's (`76495702…` in
  `wrangler.jsonc`) points at the staging database. To rotate the password, change it in
  Postgres first (`ALTER ROLE toiletmap_web WITH PASSWORD ...`), then update the Hyperdrive
  config in Cloudflare. Until the cutover the legacy site connects as the same role
  ([kill switch](runbooks/kill-switch.md)), so it needs the new password too. Neither config
  is in this repository.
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

`/admin` is server-rendered with `hono/jsx`; the routes are in `src/admin/index.tsx`. Every
page needs a session with `access:admin`, confirmed live through the Auth0 Management API
(`src/auth/access.ts`, [admin access](auth.md#admin-access)).

The admin only reviews and reports; admins change toilets on the public site. How the pages
are built, styled and linked to the site is in the
[server README](../apps/toiletmap-server/README.md#admin).

## Security at a glance

- **Two origins, two sessions.** The site and the server each have their own Auth0 sign-in
  and cookies ([auth](auth.md)).
- **The server is a public origin.** Browsers reach it through the proxy, but anyone can
  call it directly. Its own authentication, CSRF check and rate limits are the boundary,
  not the proxy.
- **Cross-site requests.** The proxy requires a same-origin `Origin` on writes
  ([client security](../apps/toiletmap-client/docs/security.md#api-proxy)). The server
  requires the same of any cookie-authenticated write (`src/middleware/csrf.ts`), and sends
  CORS headers only to `ALLOWED_ORIGINS` (legacy GraphQL: to any origin), never with
  credentials.
- **Who can write** and what is queued: [write safety](write-safety.md).
- **Database role.** The workers connect as `toiletmap_web`, which can read and write
  toilets but not delete them. `test/integration/db-grants.spec.ts` pins its grants.
- **Personal data** lives in `toilets.contributors` and `updated_by_sub`, the snapshots in
  `audit.record_version`, `pending_change` (`ip` on older rows, `submitted_by`, `submitter_sub`,
  `reviewed_by` and the text typed into `payload`) and `feedback` (`email`, and its text).
  Logs and Slack never carry it (`PERSONAL_DATA_KEYS` in
  `src/utils/logger.ts`). To remove a person's data, use the
  [erase runbook](runbooks/erase-contributor.md).
- **Headers and CSP**: [client security](../apps/toiletmap-client/docs/security.md) for the
  site; `src/middleware/security-headers.ts` for the server.
- **Secrets** are Cloudflare and GitHub secrets, never in the repository
  ([deployment](deployment.md)).

## Errors

- `validate()` (`src/common/validator.ts`) answers 400 `{message, issues}`, where `issues` is
  Zod's formatted error. This is the same in every environment. The site reads `issues` in one
  place, `apps/toiletmap-client/src/api/issues.ts`, which maps them onto form fields: change
  it with the shape. `validate("json", …)` answers 415 to a body sent with another content
  type (Hono would read it as `{}`); no body at all is still validated as `{}`.
- Anything thrown outside `/admin` reaches `app.onError`: a 500 with a generic body, unless
  `ENVIRONMENT=development` (`src/utils/environment.ts`; unset counts as public). It logs
  "Unhandled error" with method, path, the error and `signedIn`. A Hono `HTTPException` under
  500 (a body that is not valid JSON, from the validator) keeps its status, answers
  `{message}` and is not logged there.
- `/health/ready` reports a database failure as "database check failed" outside development
  (`src/routes/health.ts`).

## Client in brief

Astro on Workers with `output: "server"`. Content pages, posts, RSS and the 500 page are
prerendered. The map, forms and panels are Preact islands (`client:load`, `client:only`).
Islands get no env: the worker reads env server-side through `cloudflare:workers`. See the
[client README](../apps/toiletmap-client/README.md).

The REST response shapes the site reads (a toilet, the lists, search, statistics, place
search, queued-write, write-access and contributions bodies, the dataset manifest and its
file table), the limits both
sides enforce, the map's filter bitmask and the postcode patterns are in
`packages/api-contract`. Its schemas drop fields they do not know, because the two
workers deploy separately; the server's integration tests check that the REST read
endpoints and the 202 body send exactly the contract (`readContract`); `/dump`, `/updates`
and place search are not checked. The
site's worker parses with them (`src/server/loadLoo.ts`, `src/server/writeAccess.ts`,
`src/server/contributions.ts`,
`src/server/dataset.ts`). Browser code takes only their types and the Zod-free
`@toiletmap/api-contract/limits` and `/geohash` (the geohash coding the legacy GraphQL
strings and the map share), so no Zod ships to the browser (`src/apiContract.test.ts`
checks).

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
| `test/fixtures/` | Pinned outputs: legacy GraphQL and dataset export (do not edit), the stable API surface (rewritten only by the server's `api:baseline` script) and a legacy dataset sample |

Client (`apps/toiletmap-client/src`): see the folder map in the
[client README](../apps/toiletmap-client/README.md#folders).
