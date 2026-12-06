# AGENTS.md

> **Purpose**: This document provides AI coding assistants with essential context about the Toilet Map API project to enable effective contributions.

**Workspace layout**: This repository is a pnpm monorepo. The API/Admin worker lives in `apps/toiletmap-server` (all paths below are relative to that directory unless noted). The public-facing frontend (Astro + Preact SSR worker with the map and add/edit forms) is `apps/toiletmap-client`, shared Preact components are in `apps/toiletmap-design-system`, shared Auth0 JWT helpers are in `packages/auth`, and the Flutter mobile app is in `apps/toiletmap-app`.

## Project Overview

**Toilet Map API** is a REST API service and admin interface for managing public toilet data, deployed as a [Cloudflare Worker](https://workers.cloudflare.com/). Built on the [Hono](https://hono.dev/) framework, it provides CRUD operations for toilet records with geospatial queries, audit trails, authentication, and a server-side rendered admin dashboard.

### Key Technologies

- **Runtime**: Cloudflare Workers with Node.js compatibility mode
- **Framework**: [Hono](https://hono.dev/) v4.10+ (edge-optimized web framework)
- **Database**: PostgreSQL with PostGIS extension via Supabase
- **ORM**: Prisma v7+ with Cloudflare adapter (`@prisma/adapter-pg`)
- **Validation**: Zod v4+ for runtime schema validation
- **Authentication**: Auth0 JWT validation (RS256 tokens) + OAuth2 flow
- **Admin UI**: Server-side JSX rendering (Hono JSX, not React)
- **Testing**: Vitest with E2E integration tests
- **Deployment**: Wrangler CLI for Cloudflare Workers

## Architecture

### Core Structure

```
src/
├── app.ts                     # Hono app setup, route registration
├── index.ts                   # Cloudflare Worker entry point (fetch + scheduled)
├── types.ts                   # Shared TypeScript types
├── prisma.ts                  # Prisma client factory (runtime-aware)
├── routes/                    # HTTP route handlers (thin layer)
│   ├── loos/                  # Loo CRUD + query endpoints
│   │   ├── index.ts           # Route handlers
│   │   └── schemas.ts         # Zod request validation
│   ├── areas/                 # Area lookup endpoints
│   └── shared/                # Shared validation utilities
├── services/                  # Business logic & data access
│   ├── loo/                   # Loo domain services
│   │   ├── loo.service.ts     # Main service class (CRUD operations)
│   │   ├── sql.ts             # Complex PostGIS queries
│   │   ├── mappers.ts         # DB → API response transformers
│   │   ├── mutation.ts        # Mutation field mapping
│   │   ├── persistence.ts     # Low-level insert/update
│   │   └── types.ts           # Domain types & Zod schemas
│   ├── export/                # Daily dataset export to R2 (cron + admin button)
│   └── area.service.ts        # Area domain service
├── middleware/                # Additional middleware
│   └── require-admin-role.ts  # Role-based access control
├── admin/                     # Admin interface (SSR with Hono JSX)
│   ├── index.tsx              # Admin router
│   ├── auth.ts                # OAuth2 flow handlers
│   ├── pages/                 # Admin pages
│   │   ├── loos/              # Loo management UI
│   │   │   ├── list.tsx       # Dataset explorer
│   │   │   └── create.tsx     # Loo creation form
│   │   └── users/             # User analytics + Auth0 tooling
│   │       ├── index.tsx      # User statistics (contributor insights)
│   │       └── admin.tsx      # Auth0 permission management
│   └── components/            # Reusable UI components
├── auth/                      # Authentication utilities
│   ├── auth-context.ts        # Request auth resolver + enrichment
│   ├── middleware.ts          # Shared Hono middleware (API + admin)
│   ├── session.ts             # Cookie session management
│   └── userinfo.ts            # Auth0 /userinfo fetch helper
│                              # (JWT verification + JWKS cache: @toiletmap/auth in packages/auth)
├── docs/                      # OpenAPI documentation
│   ├── openapi.ts             # OpenAPI spec generation
│   └── generate.ts            # Doc generation script
└── generated/
    └── prisma/                # Generated Prisma client (Cloudflare runtime)

test/
├── integration/               # E2E integration tests
│   ├── setup.ts               # Test environment setup
│   ├── health.spec.ts         # Health check tests
│   ├── areas.spec.ts          # Area endpoint tests
│   ├── loos.read.spec.ts      # Read operation tests
│   ├── loos.mutation.spec.ts  # Create/update tests
│   ├── loos.dataset.spec.ts   # Search & metrics tests
│   ├── auth-cookies.spec.ts   # Session auth tests
│   └── utils/
│       ├── auth-server.ts     # Mock JWKS server
│       ├── test-client.ts     # Direct Worker invocation
│       ├── fixtures.ts        # Test data factories
│       └── cleanup.ts         # Database cleanup
└── admin/
    └── admin.spec.ts          # Admin UI tests
```

### Data Flow

1. **Request** → Route handler validates input with Zod schemas
2. **Route** → Delegates to service layer (`src/services/loo/`)
3. **Service** → Executes business logic, queries database via Prisma or raw SQL
4. **Mappers** → Transform database records to API response schemas
5. **Response** → JSON returned to client

### Key Files

- **`src/app.ts`**: Main Hono application with route registration and middleware
- **`src/index.ts`**: Cloudflare Worker entry point (exports `fetch` handler)
- **`src/services/loo/`**: Core domain logic for toilet records
  - `loo.service.ts`: Main service class with CRUD operations
  - `sql.ts`: Complex SQL queries using Prisma raw SQL (PostGIS functions)
  - `mappers.ts`: Transform DB models to API responses
  - `types.ts`: Zod schemas for request/response validation
- **`src/routes/loos/schemas.ts`**: Request validation schemas (including opening hours logic)
- **`src/admin/`**: Server-side rendered admin interface (Hono JSX)
- **`test/integration/`**: Executable documentation for all endpoints

## Domain Model

### Primary Entity: `toilets` (Toilet Record)

Key fields:
- **Identity**: `id` (24-char hex), `geohash` (geospatial indexing, auto-generated)
- **Location**: `geography` (PostGIS Point), `location` (GeoJSON, auto-generated), `area_id` (FK to areas)
- **Features**: `accessible`, `no_payment`, `baby_change`, `radar`, `attended`, `automatic`, `urinal_only`, `all_gender`, `children`, `men`, `women`
- **Metadata**: `created_at`, `updated_at`, `verified_at`, `active` (soft delete flag), `contributors` (text array), `updated_by_sub` (private: the Auth0 sub behind the latest write, set by the trigger `toilets_set_updated_by_sub` from the transaction setting `toiletmap.actor_sub` that `persistence.ts` sets; NULL for anonymous and legacy-app writes; not in the Prisma model and never in a public response)
- **Opening Hours**: 7-element JSON array `[Monday, ..., Sunday]`
  - Each day: `["HH:mm", "HH:mm"]` (open/close times)
  - Empty array `[]`: closed or unknown
  - **Special case**: `["00:00", "00:00"]` represents "open 24 hours" (not a validation error!)
- **Text Fields**: `name`, `notes`, `payment_details`, `removal_reason`

### Audit Trail: `record_version`

All mutations to `toilets` records create audit entries tracking:
- Contributor information (`auth_uid`)
- Timestamp (`ts`)
- Operation type (`op`: INSERT, UPDATE, DELETE)
- Full snapshot of changed fields (`record`)
- Previous state (`old_record`)
- Database metadata (table OID, schema, name)

### Administrative Areas: `areas`

- `id` (24-char hex)
- `name` (unique), `type` (e.g., "district", "county")
- `geometry` (PostGIS geography)
- `priority`, `dataset_id`, `version`

## Authentication & Authorization

### Two Authentication Methods

1. **Bearer Token (API clients)**:
   - Send `Authorization: Bearer <JWT>` header
   - RS256 JWT signed by Auth0
   - Validated against JWKS from `AUTH0_ISSUER_BASE_URL`

2. **Session Cookie (Admin interface)**:
   - HTTP-only cookies set by OAuth2 flow
   - `access_token` (the credential) and `id_token` (profile claims only, never a credential) cookies
   - Used for admin UI authentication
   - Cookie-authenticated POST/PUT/DELETE under `/admin` and `/api` must be same-origin (`Origin`, or `Sec-Fetch-Site: same-origin`), else 403 (`src/middleware/csrf.ts`); bearer-token and cookie-less requests are not checked

### Middleware Flow

**`optionalAuth`, `requireAuth`, `requireAdminAuth`** (`src/auth/middleware.ts`):
1. Attempt to authenticate via `Authorization: Bearer` header.
2. Fall back to the `access_token` cookie (a session whose access token fails is cleared; the `id_token` is never accepted as a credential).
3. Enrich `c.user` with `name`, `nickname`, `email` from the verified `id_token` (same `sub`) or Auth0 `/userinfo` (mirrored under `user.profile`). No browser-editable cookie feeds the profile.
4. `optionalAuth` skips auth if no credentials are provided (and treats the caller as anonymous when Auth0's JWKS cannot be fetched), `requireAuth` returns `401`, and `requireAdminAuth` redirects to `/admin/login`.
5. Tokens must have `exp`, the configured issuer and an `aud` that is exactly the expected audience (or contains it, as an array); an empty expected audience rejects every token. JWKS is cached for 10 min; if a refetch fails, keys fetched in the last 24 h keep verifying tokens.

**`requireAdminRole` middleware** (`src/middleware/require-admin-role.ts`):
- Requires `access:admin` in the token and confirmed by the Auth0 Management API (60s cache; during an outage both the permission and the block lookups fall back to the last good answer for up to 5 min), and that the user is not blocked
- Outside `ENVIRONMENT=development`, missing Management credentials or a failed lookup deny admin access (a confirmed revocation or block also clears the session)
- Protects admin-only routes. On public API routes, `isConfirmedAdmin` (same Auth0 checks) decides the admin extras: contributor names in audit reports and the heavy-read limit exemption. `hasAdminRole` (token claims only) is informational (the `/` greeting) and for machine-to-machine writes

### OAuth2 Flow (Admin Interface)

Flow implemented in `src/admin/auth.ts`:
1. **GET /admin/login** → Redirect to Auth0 authorize endpoint
2. User authenticates on Auth0
3. **GET /admin/callback** → Exchange authorization code for tokens
4. Verify both tokens, then set HTTP-only cookies (`id_token`, `access_token`), each lasting no longer than its token
5. Redirect to `/admin`
6. **GET /admin/logout** → Clear all cookies

### Environment Variables (Auth)

```bash
# Required
AUTH0_ISSUER_BASE_URL=https://your-tenant.auth0.com/
AUTH0_AUDIENCE=https://www.toiletmap.org.uk/api
AUTH0_CLIENT_ID=your_client_id              # OAuth2 client ID
AUTH0_CLIENT_SECRET=your_client_secret      # OAuth2 client secret (Cloudflare secret)
AUTH0_REDIRECT_URI=https://your-worker.workers.dev/admin/callback  # Fallback; actual redirect uses the incoming request origin
AUTH0_MANAGEMENT_CLIENT_ID=mgmt_client_id   # Auth0 Management API client (M2M)
AUTH0_MANAGEMENT_CLIENT_SECRET=mgmt_secret  # Store as a secret

# Optional
AUTH0_PROFILE_KEY=app_metadata.contributor_name  # Nested claim for contributor name
AUTH0_SCOPE=openid profile email offline_access roles access:admin
# Override defaults for the Auth0 Management API audience (defaults to https://<tenant>/api/v2/)
# AUTH0_MANAGEMENT_AUDIENCE=https://your-tenant.auth0.com/api/v2/
```

## API Endpoints

### Public Endpoints (No Auth Required)

- **GET /** - Health check (database status from the same cached check as `/health/ready`: at most one `SELECT 1` per isolate every 10 s, every 2 s after a failure, `src/services/health/readiness.ts`)
- **GET /api/docs** - Swagger UI (jsDelivr assets pinned to an exact version with SRI hashes in `src/docs/swagger-ui.ts`)
- **GET /api/docs/openapi.json** - OpenAPI spec
- **GET /admin/login** - Initiate OAuth2 flow
- **GET /admin/callback** - OAuth2 callback handler
- **GET /api/areas** - List administrative areas (name and type only)
- **GET /api/loos/:id** - Fetch single loo by ID
- **GET /api/loos?ids=** - Batch fetch loos (comma-separated or repeated `?ids=` params; de-duplicated, at most 100, each 24 characters)
- **GET /api/loos/geohash/:geohash** - Search by geohash prefix: 4-12 base32 geohash characters (lower-cased; anything else, LIKE wildcards included, is a 400). Optional `?active=true/false/any`
- **GET /api/loos/proximity** - Find nearby loos, nearest first (`lat`, `lng` required; optional `radius`, `includeInactive=true|false` (default false: active only) and `exclude=<id>`). Each item carries `active` and `distance` (metres).
- **GET /api/loos/search** - Advanced search with filters, sorting, pagination (`limit` at most 200, `(page - 1) * limit` at most 100,000). `area=` is one area by its exact name (case-insensitive); `areaName=` matches any part of a name. Results leave out `removalReason` for every caller. Other public reads (`/:id`, `?ids=`, `/geohash` with `active=false|any`, `/proximity?includeInactive=true`) still return it, since the toilet page shows a removed toilet's note. A page of more than 50 rows or one starting past row 1000 is a heavy read; anonymous answers are cached for 60s
- **GET /api/loos/metrics** - Aggregate metrics for filtered results
- **GET /api/loos/statistics** - Counts for the whole dataset and every area (toilets on the map, removed, and active toilets with each feature or verified in the last year), for the website's `/explorer` page. No parameters; `public, max-age=600` and edge-cached; not a heavy read. Aggregates only.
- **GET /api/loos/:id/reports** - Audit history (contributors redacted unless the caller holds `access:admin`, confirmed with Auth0 and not blocked)

Public routes still accept optional authentication so admin tokens can unlock extra data (e.g., contributor names in reports).

**Input limits and caching**: every `/api/loos` query and body schema and the `/api/feedback` body are `.strict()` (an unknown parameter or field is a 400). Edge-cache keys are built from the validated, normalised parameters (`normalisedCacheKey` in `src/middleware/cache.ts`; GraphQL GETs from the re-printed operation and its declared variables, `src/routes/legacy-graphql/request-shape.ts`), never the raw URL; proximity `lat`/`lng` are rounded to 5 decimals (about 1 m) first, for the query too. Heavy public reads take a stricter per-IP limit (`rateLimiters.heavyRead`, see `apps/toiletmap-server/docs/operations/rate-limiting.md`). Loo write routes refuse bodies over 64 KiB with 413 before parsing; the client proxy refuses bodies over 128 KiB while reading them.

**CORS**: `ALLOWED_ORIGINS` is a list of exact origins (wildcards and `*` are ignored), never with credentials, and `/admin/*` sends no CORS headers. Unset, it is the localhost dev origins in development and nothing elsewhere. No first-party page needs CORS (the client proxies `/api` over the service binding; the admin is same-origin); the legacy GraphQL endpoint has its own policy.

- **GET/POST /api/graphql** - Legacy GraphQL compatibility endpoint (deprecated, read-only, frozen; `src/routes/legacy-graphql/`). The client worker proxies exactly `/api` and `/api/` here with no cookies or token. Do not add fields: new features go to REST. Its output is pinned byte for byte to the golden fixtures in `test/fixtures/legacy-graphql/` (contract tests: `test/integration/legacy-graphql.*.spec.ts`); see the server README.

### Protected API Endpoints (JWT or Session Required)

- **POST /api/loos** - Create new loo (requires contributor info in JWT)
- **PUT /api/loos/:id** - Update a loo; only admins may create one with PUT (an unknown id is a 404 for anyone else)

**Write guards** (`src/routes/loos/write-guards.ts`, everyone except confirmed admins, queued or not): no `active`, `removalReason` or `location: null` in POST/PUT (400 `admin_only_fields` / `location_required`: use report/restore); a new or changed location may be anywhere in the world (the map is worldwide) except exactly 0,0, "Null Island" (400 `location_invalid`; admins may write 0,0); no `id` on POST (400 `id_not_allowed`); a move of more than 50 m is queued even for a trusted caller (202, `reason: "large_move"`). Every loo id (path, `?ids=`, `exclude`, body `id`, `areaId`, `duplicateOf`) is 24 hex characters, lowercased. Each write stores the caller's Auth0 sub in `toilets.updated_by_sub` (queued: `pending_change.submitter_sub`, which approval stores, never the moderator's). Approval credits the submitter's contributor name (`pending_change.submitted_by`), or `"Anonymous"` when there is none, never the moderator's.

Writes go live for anyone signed in unless they are blocked in Auth0 (`canWriteDirectly` in `src/middleware/require-admin-role.ts`; no permission is needed). Anonymous callers, blocked users, and users whose block status cannot be confirmed (Management API lookup failed) are queued as a `pending_change` and get `202 {queued: true, id}` (a queued PUT cannot create a new id). A session whose access token fails verification is anonymous (the `id_token` is never a credential), and machine-to-machine (client-credentials) tokens write directly only with `access:admin`. The block status comes from the Auth0 Management API (`blocked` on the user, cached per user for 60s; a failed lookup is remembered for 10s); without Management credentials nobody counts as blocked only in local dev and tests (`ENVIRONMENT=development`; the integration env defaults to it); every other environment, previews included and `ENVIRONMENT` unset, queues every signed-in change when credentials are missing. To stop someone editing, block the user in the Auth0 dashboard (blocking an admin also denies `/admin` within 60s and ends their admin session, and drops their API admin extras such as contributor names in reports; still remove `access:admin` if they should not get it back when unblocked). Every queued write uses the 1/min anon write limiter (keyed by IP, or by user for signed-in callers); signed-in writes also use the write limiter per user and per IP.

### Report, restore and verify (anyone; signed-in, unblocked callers apply directly)

- **POST /api/loos/:id/report** - `{reason: permanently_closed|does_not_exist|not_public|duplicate|other, details?, duplicateOf?, baseUpdatedAt?}`. Trusted: `active=false`, `removal_category`, `removal_reason`, `duplicate_of`; 200 with the loo and `compressed: null`. Others: 202, pending type `remove`. 409 `already_removed` / stale `conflict`; `details` required for `other`, `duplicateOf` required for (and only allowed with) `duplicate`.
- **POST /api/loos/:id/restore** - `{details?, baseUpdatedAt?}`. Trusted: `active=true`, clears category and duplicate link; 200 with `compressed`. Others: 202, pending type `restore`. 409 `not_removed`.
- **POST /api/loos/:id/verify** - no body; anyone. Callers who cannot write directly (anonymous, blocked, block status unknown) use the 1/min queued-write limiter. Sets only `verified_at`; 200 `{id, verifiedAt}`. 409 `removed` for an inactive loo.

`LooResponse` includes `removalCategory` and `duplicateOf`. Optional secret `MODERATION_SLACK_WEBHOOK` (off when unset) posts a counts-only "N changes awaiting review" message when something is queued, a "N toilets removed in the last 24 hours" message with the toilet's admin link on every direct removal, and a message with the toilet's admin link when an account reaches its daily cap (all throttled; never names, emails, subs or free text; `src/services/moderation-alert.ts`).

**Daily caps** (`src/services/write-caps.ts`): a non-admin account's direct removals (trusted reports) and moves (any location change of a located toilet) are counted together from `audit.record_version` by `updated_by_sub` over the last 24 h (partial index `record_version_updated_by_sub_ts`); once it has made `ACCOUNT_DAILY_CAP` (wrangler var, default 100; `0` queues all) the next one is queued, 202 `reason: "daily_cap"`. The count and the write share one transaction under a per-account advisory lock (`LooService.runUnderDailyCap`), so parallel requests cannot overshoot. Confirmed admins are exempt; a failed count queues. Integration tests default the cap to 1000000 (`test/integration/utils/env.ts`) because history outlives cleanup; `loos.daily-cap.spec.ts` uses fresh subs.

**Write kill switch** (`src/services/write-mode.ts`, `src/middleware/write-mode.ts`, runbook `docs/runbooks/kill-switch.md`): KV namespace binding `SETTINGS`, key `write_mode` = `open` | `queue` | `read-only` (cached 10 s per isolate; no binding or key = `open`; an unknown value = `read-only`). `read-only`: every non-GET under `/api/loos` (admins too) is 503 `{error: "read_only"}` with `Retry-After: 300`, and `/admin/pending` approve/reject redirect with `notice=read-only`; `/api/feedback` and other admin POSTs stay open. It does not stop the legacy app's writes to the shared database before cutover, nor direct SQL. `queue`: every non-admin write is queued (202 `reason: "queue_mode"`; verify still applies under the 1/min limit). Bound for local dev only (`wrangler.jsonc` top level); production needs the owner to create the namespace (TODO in `env.production`). Tests pass an in-memory KV (`test/integration/utils/kv-fake.ts`). The client shows "Editing is paused" on a `read_only` 503 (`apps/toiletmap-client/src/api/writeMode.ts`).

**Runbooks** (repo root `docs/runbooks/`): `kill-switch.md`, `revert-by-account.md` and `erase-contributor.md`; the SQL ones run from `docs/runbooks/sql/*.sql` with psql variables and are rehearsed by `test/integration/runbooks.spec.ts`.

### Feedback (public, unauthenticated)

- **POST /api/feedback** - `{text, email?, route?}` as JSON or a URL-encoded form (`src/routes/feedback/index.ts`). Stored in `public.feedback`; 200 `{ok: true, message}` (200, not 201: the Flutter app treats only 200 as success). Legacy-compatible: the Flutter app posts a form with `email: ""` and no Origin header; the legacy website posted the same fields as JSON. 400 for empty/over-5000-character text or an invalid email; `route` is truncated to 255. Rate limited per IP on the write binding (`feedback:<ip>`). Unknown fields are a 400 (none of the callers sends any). When `MODERATION_SLACK_WEBHOOK` is set, a counts-only "N feedback messages in the last 24 hours" message goes to Slack via `waitUntil`, throttled like the moderation alert (when the count reaches 1, 5, 10, 25, ..., else at most once per isolate every 10 minutes); the text, route, email and IP are never sent to Slack, and the email and IP are never logged. Optional secret `TURNSTILE_SECRET_KEY` (off when unset) requires a `turnstileToken`/`cf-turnstile-response`; enabling it rejects the legacy Flutter app, which cannot send one, and the website's own /feedback form, which has no Turnstile widget yet (add one, with a public site key, before setting the secret). The client worker proxies it (`PUBLIC_POST_PATHS` in `apps/toiletmap-client/src/utils/api.ts`), allowing a missing Origin and never attaching the access token.
- **GET /admin/feedback** (newest first, 25 a page), **GET /admin/feedback/:id/delete** (confirmation), **POST /admin/feedback/:id/delete** (needs `confirm=delete`). Deleting needs migration `20261118001500_feedback_admin_delete.sql` (DELETE grant and policy for `toiletmap_web`).

### Geocoding (public, unauthenticated)

- **GET /api/geocode?q=[&mode=suggest]** - GB place/postcode search for the website's search boxes (`src/routes/geocode/index.ts`, `src/services/geocode/geocode.ts`). 200 `{results: [{label, lat, lng, bbox?, kind: 'postcode'|'place'}], attribution}`; `bbox` is `[west, south, east, north]`. Postcodes and outcodes go to postcodes.io first; everything else (and unknown postcodes) to Nominatim (`countrycodes=gb`, User-Agent `ToiletMap/1.0 (+https://www.toiletmap.org.uk)`). `mode=suggest` (search-as-you-type) only ever asks postcodes.io and never Nominatim (its policy forbids autocomplete); the client only types-ahead postcode-shaped input and searches places on Enter. Nominatim is limited in layers: 1 request/s per isolate with at most one queued (more answer 503 `geocoder_busy`), a budget shared by every isolate in a location (`RATE_LIMIT_ADMIN` under the constant key `nominatim`, 60/min), and explicit searches limited per IP (`RATE_LIMIT_WRITE` under `geocode:<ip>`, 20/min, key not logged) on top of the read limiter. Nominatim results carry `attribution` (OSM/ODbL), which the UI must show. Cached 24 h in browsers and in-isolate memory (the edge cache, keyed on mode and normalised query, only works on a custom domain); 400 for a query under 2 or over 200 characters or an unknown mode; 502 `geocoder_unavailable` on upstream errors/timeouts. The query is never logged. The client proxies it as GET only (`PUBLIC_GET_PATHS`). Tests mock fetch: never call the real geocoders from tests.

### Admin Interface Routes (Session Auth Required)

- **GET /admin** - Admin dashboard
- **GET /admin/loos** - Dataset explorer with filters, search, metrics, and pagination
- **GET /admin/loos/create** - Loo creation form
- **POST /admin/loos** - Create loo via admin form (form submission)
- **GET /admin/users/statistics** (alias `/admin/users`) - Contributor analytics / user statistics dashboard
- **GET /admin/users/admin** - Auth0-backed user administration (view + edit permissions)
- **POST /admin/users/admin/permissions** - Toggle `access:admin` via Auth0 Management API
- **POST /admin/dataset/regenerate** - Run the dataset export now (button on `/admin/loos`; refused within 5 minutes of another run)
- **GET /admin/logout** - Clear session and redirect to login

**Dataset export:** `src/services/export/` publishes active toilets daily (production cron `17 0 * * *`, `scheduled()` in `src/index.ts`) to the `EXPORTS` R2 bucket, in the legacy export's exact columns (pinned by `test/fixtures/dataset-export/`); the client serves them at `/dataset/*`. Columns are an allowlist in `LooService.getAllForExport`: never add private ones (`contributors`, `removal_reason`, pending-change data). The bucket and cron exist in `env.production` only, in both workers: the `toiletmap-exports` bucket must exist before either worker is deployed to production, or the deploy fails. See `docs/operations/dataset-export.md`.

## Development Workflows

### Setup

```bash
pnpm install                   # Install dependencies
cp .env.example .env           # Configure environment variables
pnpm prisma:generate           # Generate Prisma client
pnpm supabase:start            # Start local Postgres (Docker)
pnpm dev                       # Start dev stack (Wrangler + Vite + auth server)
```

### Common Commands

```bash
pnpm dev                       # Start Cloudflare Workers dev stack (incl. auth server)
pnpm dev:api                   # Start Wrangler + Vite only (use with real Auth0)
pnpm start                     # Alias for dev
pnpm build                     # Build for production (generates Prisma client)
pnpm check                     # TypeScript type checking + dry-run deploy
pnpm typecheck                 # TypeScript type checking only
pnpm deploy                    # Deploy to Cloudflare Workers

# Database
pnpm prisma:generate           # Generate Prisma clients (both runtimes)
pnpm supabase:start            # Start Supabase (Postgres + PostGIS)
pnpm supabase:stop             # Stop Supabase
pnpm supabase:reset            # Reset DB with migrations + seed data

# Testing (Supabase must already be running; see "Testing & CI")
pnpm test:e2e                  # Run unit, admin and integration tests
pnpm test:e2e test/integration/loos.read.spec.ts  # Run single test file
pnpm typecheck:test            # Type-check src, test/ and scripts/

# Documentation
pnpm docs:generate             # Generate OpenAPI spec
```

### Testing Strategy

- **Suites**: `test/unit/`, `test/admin/` and `test/integration/` (endpoint coverage), all run by `pnpm test:e2e`
- **Test Client**: Direct Worker invocation via `app.fetch()` (no HTTP server)
- **Database**: Requires the local Supabase stack (`pnpm supabase:start`); setup fails fast if it is unreachable or missing migrations
- **Auth**: Mock JWKS server at `http://127.0.0.1:44555/` issues deterministic test tokens
- **Fixtures**: Reusable test data factories in `test/integration/utils/fixtures.ts`
- **Cleanup**: Automated database cleanup between tests

### Prisma Workflow

The project uses **dual Prisma clients** to support both Cloudflare Workers and Node.js test environments:

1. **Cloudflare Workers client**: `src/generated/prisma/` (uses `@prisma/adapter-pg`)
2. **Node.js test client**: `test/integration/generated/client/` (standard Node.js runtime)

**Schema Changes**:
1. Edit `prisma/schema.prisma`
2. Run `pnpm prisma:generate` (generates both clients)
3. Import from `src/generated/prisma/client` in application code
4. Import from `test/integration/generated/client` in test code

**Important**: Never import Prisma types via relative paths to `prisma/src/generated/` or `node_modules/.prisma/`

### Database Migrations

The project uses **Supabase migration tooling** (NOT Prisma migrations) because Prisma doesn't fully support the PostgreSQL/PostGIS features used in this project.

**Migration Files Location**: `supabase/migrations/`

**Creating New Migrations**:

1. **Manual Migration Creation**:
   ```bash
   # Create a new migration file with timestamp prefix
   # Format: YYYYMMDDHHMMSS_description.sql
   # Example: 20251125000000_add_geohash_indexes.sql
   ```

2. **Migration File Structure**:
   ```sql
   -- Description of what the migration does
   -- Include rollback instructions in comments

   CREATE INDEX IF NOT EXISTS idx_name ON table_name (column);
   ```

3. **Applying Migrations Locally**:
   ```bash
   # Reset database (drops all data, reapplies all migrations + seed)
   pnpm supabase:reset

   # Or start Supabase (applies pending migrations)
   pnpm supabase:start
   ```

4. **Verifying Migrations**:
   ```bash
   # Connect to local database with admin access
   psql postgresql://postgres:postgres@localhost:54322/postgres

   # Check table structure
   \d table_name

   # Check indexes
   \di
   ```

5. **Migration Best Practices**:
   - Use `IF NOT EXISTS` for idempotent migrations
   - Add descriptive comments explaining the purpose
   - Include rollback commands in comments
   - Test locally before deploying to production
   - Keep migrations small and focused on one change
   - Always run integration tests after applying migrations
   - Grant new tables to `toiletmap_web` explicitly (only what the worker needs). Since `20261124000000_harden_grants_and_functions.sql`, tables and sequences that `postgres` (i.e. a migration) creates in `public` are no longer granted to `anon` and `authenticated` (unused Data API roles) by default; functions still get `EXECUTE` for everyone, so `REVOKE EXECUTE ... FROM PUBLIC, anon, authenticated` on any new `SECURITY DEFINER` function. Only `postgres` can run the `audit` schema functions, and the migration fails itself if that end state does not hold. Give new functions an explicit `SET search_path = pg_catalog, public, extensions, pg_temp` (PostGIS lives in `extensions`; never `''`). `test/integration/db-grants.spec.ts` checks these grants

**Production Deployment**:
Production migrations are applied by the `migrate` job of `.github/workflows/deploy-production.yml` on every push to `main`, before either worker deploys (see `docs/deployment.md`). Coordinate timing with the team for migrations that may impact performance (e.g., creating indexes on large tables).

**CRITICAL**: Do NOT use `prisma migrate` commands - they will not work correctly with this project's schema.

### Adding New Routes

1. Create route handler in `src/routes/<domain>/`
2. Define Zod schemas for request/response validation in `schemas.ts`
3. Implement business logic in `src/services/<domain>/`
4. Add E2E tests in `test/integration/<domain>/`
5. Update `src/app.ts` to register new routes
6. Update OpenAPI documentation if needed

## Testing & CI

Run from the repository root (Docker must be running for anything that touches the database).

```bash
# Client (apps/toiletmap-client)
pnpm --filter toiletmap-client test        # Vitest: unit, component, SSR render (render test needs a prior `build`)
pnpm --filter toiletmap-client typecheck   # tsc + astro check
pnpm --filter toiletmap-client test:e2e    # Playwright (see apps/toiletmap-client/e2e/README.md)

# Design system (apps/toiletmap-design-system)
pnpm --filter toiletmap-design-system test
pnpm --filter toiletmap-design-system typecheck

# Shared auth package (packages/auth: JWT verification, no database)
pnpm --filter @toiletmap/auth test
pnpm --filter @toiletmap/auth typecheck

# Server (apps/toiletmap-server)
pnpm --filter toiletmap-server typecheck
pnpm --filter toiletmap-server typecheck:test   # src + test/ + scripts/
pnpm --filter toiletmap-server test:e2e         # needs local Supabase on :54322
```

- **TypeScript versions**: the root uses TypeScript 7 (native compiler). The client pins `typescript` 6.0.3 because `@astrojs/check` needs the TypeScript JS language-service API, which TS 7 does not ship. This still holds for `@astrojs/check` 0.9.12 (peer `typescript ^5 || ^6`), and `astro check` reports TS 7 as unsupported.
- **Playwright prerequisites**: local Supabase running (`pnpm --filter toiletmap-server supabase:start`), `pnpm --filter toiletmap-server prisma:generate`, and browsers (`pnpm exec playwright install chromium webkit` in `apps/toiletmap-client`). Playwright starts the server and client itself. A reused local stack may be missing newer migrations: run `npx -y supabase@2.122.1 migration up --local` in `apps/toiletmap-server`.
- **CI jobs** (`.github/workflows/ci.yml`): `Biome (Lint & Format)`, `Type Check` (server typecheck + typecheck:test, auth package typecheck) and `Integration Tests` (auth package tests, server `test:e2e`) are **required** by the branch ruleset. `Workflow Lint` (actionlint + zizmor on `.github/workflows`), `Client Checks` (design-system tests + typecheck, client typecheck, build, client tests), `Knip (unused code)` (`pnpm knip`: fails on unused files and dependencies, lists unused exports), `E2E (Playwright)`, `Mobile App (Flutter)` and `Cloudflare Build Check` also run on every PR but are not required.
- **Workflows**: pin every action to a full commit SHA with a `# vX.Y.Z` comment, keep secrets in step `env`, and give each job only the permissions it needs; `test/unit/deploy-workflows.test.ts` and `test/unit/wrangler-config.test.ts` (server) guard the deploy rules (main-only production jobs, preview secrets via `wrangler secret put`, separate preview rate-limit namespaces, `preview_urls: false` in production). See `docs/deployment.md`.

## Admin Interface Architecture

### Technology Stack

- **Rendering**: Server-side JSX (Hono JSX, compiles to HTML strings)
- **Not React**: JSX syntax but no client-side React runtime
- **Client-side JS**: Vanilla JavaScript embedded in `<script>` tags
- **Styling**: CSS with custom properties (design tokens)
- **Icons**: Font Awesome CDN

### Dataset Explorer Features (`/admin/loos`)

The dataset explorer (`src/admin/pages/loos/list.tsx`) provides:

1. **Real-time Metrics Panel**:
   - Total count, active, verified, accessible, radar, payment-free
   - Feature coverage with visual progress bars
   - Top 5 areas by toilet count

2. **Advanced Filtering**:
   - Status (active/inactive)
   - Accessibility (accessible/not accessible)
   - Payment (free/paid)
   - Radar (RADAR key required/not required)
   - Verification (verified/unverified)
   - Area (dropdown with all areas)
   - Full-text search (name, notes, geohash)

3. **Data Table**:
   - Sortable columns (name, updated, verified, created)
   - Pagination with configurable page size (10, 25, 50, 100, 200)
   - Inline feature icons (accessible, payment, radar, etc.)
   - Click to view loo details

4. **Client-side State Management**:
   - Embedded vanilla JS fetches from `/api/loos/search` and `/api/loos/metrics`
   - Renders dynamic table rows
   - Updates pagination controls
   - Handles filter/search interactions

### User Tooling

- **User Statistics (`/admin/users/statistics`, alias `/admin/users`)**
  - Contributor search with autosuggest (backed by `UserInsightsService`). `"Anonymous"` is the placeholder that approved anonymous changes are credited to, not an account: the list shown before a search leaves it out, but a search finds it
  - Activity snapshot cards, area coverage, recent loos, and audit timeline
  - Quick links into `/admin/loos/:id` and `/api/loos/:id`
- **User Administration (`/admin/users/admin`)**
  - Searches the Auth0 directory by email/name/subject
  - Shows profile metadata (created, last login, login count) and all API permissions
  - Toggle button for `access:admin` (dashboard access). Editing needs no permission; the page tells admins to block a user in the Auth0 dashboard to stop them editing, and says when the selected user is blocked
  - Powered by `Auth0ManagementClient` (`src/services/auth0/management.ts`) which wraps the Auth0 Management API with token caching
  - Requires dedicated `AUTH0_MANAGEMENT_CLIENT_ID` / `AUTH0_MANAGEMENT_CLIENT_SECRET` credentials (plus optional `AUTH0_MANAGEMENT_AUDIENCE`). Missing credentials trigger a warning banner and disable write actions.

### Loo Creation Form (`/admin/loos/create`)

Form-based loo creation with:
- Coordinate input (lat/lng)
- Feature checkboxes (accessible, payment, radar, etc.)
- Opening hours editor (24-hour toggle per day)
- Area selection dropdown
- Notes field
- Form submission creates loo via POST to `/admin/loos`

## Cloudflare Workers Deployment

### Configuration (`wrangler.jsonc`)

```jsonc
{
  "name": "toiletmap-server",
  "main": "./src/index.ts",
  "compatibility_date": "2026-11-01",
  "compatibility_flags": ["nodejs_compat"],
  "vars": {
    "AUTH0_ISSUER_BASE_URL": "https://gbptm.eu.auth0.com/",
    "AUTH0_AUDIENCE": "https://www.toiletmap.org.uk/api",
    "AUTH0_SCOPE": "openid profile email offline_access roles access:admin"
  },
  "env": {
    "production": {
      "vars": {
        "AUTH0_REDIRECT_URI": "https://your-worker.workers.dev/admin/callback" // Fallback; runtime derives the redirect from request origin
      }
    },
    "development": {
      "vars": {
        "AUTH0_REDIRECT_URI": "http://localhost:8787/admin/callback" // Local fallback when origin cannot be determined
      }
    }
  },
  "observability": {
    "logs": {
      "enabled": true,
      "head_sampling_rate": 1,
      "invocation_logs": true,
      "persist": true
    }
  }
}
```

### Secrets Management

Store sensitive values as Cloudflare secrets (not in `wrangler.jsonc`):

```bash
wrangler secret put AUTH0_CLIENT_SECRET
wrangler secret put AUTH0_MANAGEMENT_CLIENT_SECRET
```

Required secrets:
- `AUTH0_CLIENT_SECRET` - OAuth2 client secret (admin login + user-facing API)
- `AUTH0_MANAGEMENT_CLIENT_SECRET` - Auth0 Management API client secret (required for `/admin/users/admin`)

### Deployment Workflow

```bash
pnpm check      # Type-check + dry-run deploy
pnpm build      # Build (generates Prisma client)
pnpm deploy     # Deploy to Cloudflare Workers
```

### Production Considerations

- **No filesystem access**: Prisma client uses in-memory WASM engine
- **Connection pooling**: Use `@prisma/adapter-pg` with connection string
- **Cold starts**: First request may be slower due to Prisma initialization
- **Observability**: Full logging enabled via Cloudflare dashboard
- **Node.js compatibility**: Required for Prisma and jsonwebtoken libraries

## Common Patterns

### Schema Validation

```typescript
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';

const schema = z.object({ name: z.string() });

app.post('/endpoint', zValidator('json', schema), async (c) => {
  const validated = c.req.valid('json'); // Type-safe!
  // ...
});
```

### Response Mappers

```typescript
// Always use mappers for consistency
import { mapLoo } from '@/services/loo/mappers';

const toilet = await prisma.toilets.findUnique({ where: { id } });
return c.json(mapLoo(toilet));
```

### Geospatial Queries (PostGIS)

```sql
-- Use PostGIS functions in raw SQL (src/services/loo/sql.ts)
SELECT *
FROM toilets
WHERE ST_DWithin(
  geography,
  ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography,
  $3
)
AND active = true
ORDER BY geography <-> ST_SetSRID(ST_MakePoint($1, $2), 4326)::geography;
```

### Raw SQL with Prisma

```typescript
import { Prisma } from '@/generated/prisma/client';

const result = await prisma.$queryRaw<Array<Toilet>>`
  SELECT * FROM toilets
  WHERE geohash LIKE ${geohash + '%'}
  AND active = ${active}
`;
```

### Contributor Extraction

```typescript
// Extract contributor name from JWT claims
const contributorPath = env.AUTH0_PROFILE_KEY || 'name';
const contributor = contributorPath.split('.').reduce(
  (obj, key) => obj?.[key],
  user
) as string;
```

## Recent Major Changes

### Cloudflare Workers Migration (2025-11)

- **Runtime**: Migrated from Node.js standalone server to Cloudflare Workers
- **Prisma**: Dual client setup (Cloudflare adapter for Workers, Node.js for tests)
- **Deployment**: Wrangler CLI replaces traditional Node.js deployment
- **Admin Interface**: SSR with Hono JSX (no separate frontend)

### Admin Interface (2025-11)

- **Added**: Server-side rendered admin dashboard with OAuth2 authentication
- **Dataset Explorer**: Advanced search, filtering, metrics, pagination
- **Loo Creation**: Form-based loo creation interface
- **Session Management**: HTTP-only cookie-based sessions

### Opening Hours Validation (2025-11)

- **Schema Update**: `["00:00", "00:00"]` now represents "open 24 hours" (previously invalid)
- **Validation**: `src/routes/loos/schemas.ts` special-cases this format to bypass "open < close" check
- **Admin UI**: Tri-state toggles (Closed / 24 Hours / Custom) for opening hours

## Important Constraints

### Do NOT

- ❌ Import Prisma types via relative paths to `prisma/src/generated/` or `node_modules/.prisma/`
- ❌ Use wrong Prisma client (use Workers client in `src/`, Node.js client in `test/`)
- ❌ Use `prisma migrate` commands - this project uses Supabase migrations instead
- ❌ Mutate database directly in route handlers (delegate to services)
- ❌ Add business logic to mappers (keep them pure transformation functions)
- ❌ Use `["00:00", "00:00"]` opening hours without understanding it means "24 hours open"
- ❌ Skip E2E tests when adding/modifying endpoints
- ❌ Use filesystem operations in Cloudflare Workers (not supported)
- ❌ Deploy without running `pnpm check` first
- ❌ Log who a caller is: no IP, user agent, query string or search term, email, Auth0 sub or contributor name (L15). Log `requestId`, route, status or `signedIn` instead; `src/utils/logger.ts` drops `PERSONAL_DATA_KEYS` as a backstop

### DO

- ✅ Use Zod schemas for all request/response validation
- ✅ Keep route handlers thin (validate → delegate → respond)
- ✅ Add E2E test cases for new features or bug fixes
- ✅ Use Supabase migrations for all database schema changes (see Database Migrations section)
- ✅ Use `Prisma.sql` tagged template for raw SQL queries
- ✅ Follow existing patterns in `src/services/loo/` for consistency
- ✅ Use mappers to transform DB records to API responses
- ✅ Update `ONBOARDING.md` if introducing new architectural patterns
- ✅ Store secrets in Cloudflare Workers secrets (not in code or wrangler.jsonc)
- ✅ Test locally with `pnpm dev` before deploying

## Known Gotchas

1. **Database Migrations**: Use Supabase migrations (NOT `prisma migrate`) - Prisma doesn't fully support this project's PostgreSQL/PostGIS features
2. **Opening Hours Format**: `["00:00", "00:00"]` is valid and means "24 hours" (not a validation error)
3. **Geohash Queries**: Prefix matching uses `LIKE 'prefix%'`. The REST route lower-cases and only accepts 4-12 base32 characters; the service returns `[]` for any non-base32 prefix, so a wildcard never reaches the `LIKE`
4. **Auth Profile Key**: If using nested Auth0 profile fields, set `AUTH0_PROFILE_KEY` to the namespaced claim URL or path (e.g., `app_metadata.contributor_name`)
5. **Prisma Client Location**: Always import from `src/generated/prisma/client` in app code, `test/integration/generated/client` in tests
6. **Test Database**: The test suite never starts Supabase; run `pnpm supabase:start` first. A reused stack may need `pnpm exec supabase migration up --local` (non-destructive) after new migrations land
7. **Soft Deletes**: Filter by `active = true` in most queries (see `src/services/loo/sql.ts` examples)
8. **Cloudflare Cold Starts**: First request after deploy may be slower due to Prisma initialization
9. **JWKS Caching**: Auth0 signing keys are cached (5 entries, 10 min TTL) - rate-limited to 10 requests/min
10. **Dual Prisma Clients**: Never mix imports - always use the correct client for your runtime
11. **Session Cookies**: Admin interface uses HTTP-only cookies; test with browser or cookie-aware HTTP client
12. **Anonymous Mutations**: `POST /api/loos` and `PUT /api/loos/:id` without auth return 202 (queued) not 401. Integration tests that call these endpoints unauthenticated must track the returned `id` via `cleanupManager.trackPendingChange(body.id)` to avoid polluting the test DB.
13. **Pending-Change Tests**: Use `getPrismaClient()` from `test/integration/setup.ts` to seed or inspect `pending_change` rows directly in integration tests.

## Documentation

- **README.md**: Quick start, API endpoint reference, setup instructions
- **docs/onboarding/**: Deep dive for new contributors (architecture, testing, workflows)
- **test/integration/**: Executable documentation for all endpoints
- **OpenAPI**: Generate with `pnpm docs:generate` → view at `/api/docs` when server running

## Support Channels

- **Documentation**: Start with `README.md` and `ONBOARDING.md`
- **Tests**: Treat `test/integration/` as executable documentation
- **Code Comments**: Add context for non-obvious decisions; update this file for architectural changes
- **Cloudflare Logs**: Use Cloudflare dashboard for production logs and errors

---

**Last Updated**: 2026-11-17
**Maintainer**: Public Convenience Ltd.
**Repository**: `public-convenience-ltd/toiletmap-next`
**Deployment**: Cloudflare Workers
