# Toilet Map API

A REST API and admin interface for managing public toilet data across the UK. Deployed as a [Cloudflare Worker](https://workers.cloudflare.com/) with PostgreSQL + PostGIS for spatial queries, Auth0 for authentication, and server-side rendered admin dashboard.

[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue)](https://www.typescriptlang.org/)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-orange)](https://workers.cloudflare.com/)
[![Prisma](https://img.shields.io/badge/Prisma-7.x-brightgreen)](https://www.prisma.io/)
[![PostGIS](https://img.shields.io/badge/PostGIS-3.x-blue)](https://postgis.net/)

## Features

- **🗺️ Geospatial API**: Proximity search, geohash indexing, and spatial queries powered by PostGIS
- **⚡ Edge Deployment**: Global low-latency access via Cloudflare's 300+ data centers
- **🔐 Secure Authentication**: Auth0 JWT validation with RS256 + OAuth2 session flow
- **📝 Complete Audit Trail**: Full history tracking for all data mutations
- **🎨 Admin Dashboard**: Server-side rendered interface for data management (Hono JSX)
- **✅ Type-Safe**: End-to-end TypeScript with Prisma ORM and Zod validation
- **🛡️ Rate Limiting**: Datacenter-level rate limiting via Cloudflare API

## Quick Start

```bash
# Install dependencies
pnpm install

# Generate Prisma clients
pnpm prisma:generate

# Start local database (PostgreSQL + PostGIS in Docker)
pnpm supabase:start

# Start dev stack (Worker + admin UI + local auth server)
pnpm dev
```

`pnpm dev` runs Vite (admin assets), Wrangler dev server, and the bundled auth server on http://127.0.0.1:44555. The API + admin UI are available at [http://localhost:8787](http://localhost:8787).

**Verify setup:**

```bash
curl http://localhost:8787/
# Response: {"status":"ok"}

pnpm test:e2e  # Run integration tests
```

> **Note**: Auth0 credentials are **optional** for local development. The project uses a test auth server by default. See [Authentication Setup](#authentication-for-local-development) below.

📚 See [Quick Start Guide](docs/getting-started/quick-start.md) for detailed setup

## Authentication for Local Development

The project includes a **test auth server** that runs automatically during development and integration tests. You can build and test authenticated features **without setting up Auth0**.

### Using Test Auth Server

`pnpm dev` launches Wrangler, the Vite asset watcher, and the local auth server on `http://127.0.0.1:44555/`. Open a second terminal for commands like `pnpm token:issue`. If you only need the auth server (for example when running tests against a deployed worker), start it standalone with `pnpm auth:server`.

**Option 1: Generate test tokens** (recommended for API testing)

```bash
# Terminal 1: start the dev stack (includes auth server)
pnpm dev

# Terminal 2: generate a token
pnpm token:issue

# Use the token in API requests
curl -H "Authorization: Bearer $(pnpm token:issue)" http://localhost:8787/api/loos/search
```

> **Note**: `pnpm token:issue` requires the auth server to be running on port 44555.

**Option 2: Admin UI Login** (OAuth2 flow supported!)

```bash
pnpm dev
# Visit http://localhost:8787/admin and click Login (then hit "Continue as Test User")
```

The test auth server provides:

- JWKS endpoint at `http://127.0.0.1:44555/`
- Valid JWT tokens that work with the Auth0 middleware
- Configurable user claims (name, email, permissions)
- Interactive login portal so `/authorize` flows look like Auth0 (click the button to continue)

#### Customising the demo user

Open the local login dialog and tailor the issued tokens before signing in:

- Toggle **`access:admin`** or add comma/newline-separated permissions (no permission is needed to edit loos: anyone signed in writes directly unless blocked in Auth0)
- Override the subject, name, nickname, email, avatar, and contributor display name (`app_metadata.contributor_name`)
- Edit the OAuth **scope** to test different combinations
- Paste any JSON blob to merge custom claims into the ID token, access token, and `/userinfo` response (great for simulating Auth0 namespaces)

Changes are reflected instantly in the preview card, and client-side JSON validation helps catch typos before submitting.

Need to connect to real Auth0 or run the worker without the bundled auth? Use `pnpm dev:api` (Wrangler + Vite only) and either run `pnpm auth:server` separately or set real Auth0 credentials below.

### Using Production Auth0 (Optional)

To test against a real Auth0 tenant, override the default configuration in your `.env` file:

```bash
AUTH0_ISSUER_BASE_URL=https://your-tenant.auth0.com/
AUTH0_AUDIENCE=https://www.toiletmap.org.uk/api
AUTH0_CLIENT_ID=your_client_id
AUTH0_CLIENT_SECRET=your_client_secret
# Optional fallback; runtime derives redirect URI from the current request origin
# AUTH0_REDIRECT_URI=http://localhost:8787/admin/callback
AUTH0_SCOPE=openid profile email offline_access roles access:admin
```

📚 See [Authentication Documentation](docs/authentication/overview.md) for details.

## Documentation

### Getting Started

- [📖 Quick Start](docs/getting-started/quick-start.md) - Get running in 5 minutes
- [📖 Detailed Setup](docs/onboarding/environment.md) - Comprehensive onboarding
- [🔧 Common Tasks](docs/onboarding/workflows.md) - Development workflows

### Architecture

- [🏗️ System Overview](docs/architecture/overview.md) - Architecture diagrams and design principles
- [🔄 Request Flow](docs/architecture/request-flow.md) - Sequence diagrams for common flows
- [🗄️ Database Schema](docs/onboarding/data-flow.md) - PostGIS spatial database
- [🔐 Authentication](docs/authentication/overview.md) - Auth0 OAuth2/JWT implementation

### Development

- [✅ Testing Guide](docs/development/testing.md) - Writing and running tests
- [⚡ Rate Limiting](docs/operations/rate-limiting.md) - Rate limiting strategy and configuration

### Operations

- [🚀 Deployment](docs/operations/deployment.md) - Production deployment guide
- [📈 Monitoring](docs/operations/monitoring.md) - Logs, metrics, and alerts
- [📦 Dataset export](docs/operations/dataset-export.md) - Daily JSON/CSV export to R2, the `/dataset` downloads, running it locally

## Project Structure

```
.
├── src/
│   ├── app.ts                    # Hono application setup
│   ├── routes/                   # HTTP route handlers
│   │   ├── loos/                # Loo CRUD + search endpoints
│   │   └── areas/               # Area (region) endpoints
│   ├── services/                 # Business logic layer
│   │   ├── loo/                 # LooService
│   │   └── area/                # AreaService
│   ├── middleware/               # HTTP middleware
│   │   ├── cloudflare-rate-limit.ts
│   │   └── rate-limit.ts
│   ├── auth/                     # Authentication
│   │   ├── middleware.ts        # Auth middleware
│   │   ├── session.ts           # Session management
│   │   └── userinfo.ts          # Auth0 userinfo
│   ├── admin/                    # Server-side rendered admin UI
│   │   ├── components/          # JSX components
│   │   └── pages/               # Admin pages
│   └── generated/prisma/         # Generated Prisma client
├── test/
│   ├── integration/              # E2E integration tests
│   └── fixtures/                 # Test data factories
├── supabase/
│   └── migrations/               # Database migrations
├── docs/                         # Documentation
│   ├── getting-started/
│   ├── architecture/
│   └── development/
└── wrangler.toml                 # Cloudflare Workers config
```

## Technology Stack

| Layer              | Technology                         |
| ------------------ | ---------------------------------- |
| **Runtime**        | Cloudflare Workers (V8 isolates)   |
| **Framework**      | Hono 4.x                           |
| **Language**       | TypeScript 5.x (strict mode)       |
| **Database**       | PostgreSQL 15+ with PostGIS 3.x    |
| **ORM**            | Prisma 7.x with Cloudflare adapter |
| **Validation**     | Zod + @hono/zod-validator          |
| **Authentication** | Auth0 (RS256 JWT + OAuth2)         |
| **Testing**        | Vitest with E2E integration tests  |
| **Admin UI**       | Hono JSX (server-side rendering)   |

## API Endpoints

### Public API

| Endpoint                     | Method   | Description                            |
| ---------------------------- | -------- | -------------------------------------- |
| `/api/loos/:id`              | GET      | Get loo by ID                          |
| `/api/loos?ids=`             | GET      | Get loos by IDs (batch)                |
| `/api/loos/proximity`        | GET      | Search by lat/lng/radius               |
| `/api/loos/geohash/:geohash` | GET      | Search by geohash prefix               |
| `/api/loos/search`           | GET      | Full-text search with filters (results leave out `removalReason`; `area` is one area by exact name; anonymous answers cached 60s) |
| `/api/loos/statistics`       | GET      | Counts overall and per area, for the website's /explorer (no parameters; cached 10 min) |
| `/api/loos/:id/reports`      | GET      | Get loo update history                 |
| `/api/loos`                  | POST     | Create loo (auth required)             |
| `/api/loos/:id`              | PUT      | Update loo (auth required)             |
| `/api/graphql`               | GET/POST | Legacy GraphQL (deprecated, read-only) |

### Breaking changes for REST API consumers (S1 hardening)

First-party callers (the website through its proxy, the admin explorer and the Flutter app) are unaffected; third-party integrators should be told before launch:

- **Unknown query parameters are a 400** on every `GET /api/loos*` route, so a cache-buster such as `?_=123` or `?v=2` is refused (send none: responses already carry `Cache-Control`). `POST /api/feedback` with an unknown body field is a 400 too.
- **Geohash prefixes** (`/api/loos/geohash/:geohash`) must be 4-12 base32 characters; 1-3 characters used to work.
- **`ids`** (`GET /api/loos?ids=`): at most 100 distinct ids, each exactly 24 characters.
- **Search paging**: `limit` at most 200 and `(page - 1) * limit` at most 100,000.
- **Heavy-read limit**: `/search` with `limit` over 50 or starting past row 1000, `/metrics`, `/dump?rich=true`, 4-character geohash prefixes and `/proximity` with `radius` over 5000 m share 20 requests a minute per IP (edge-cache hits count), on top of the general read limit. Confirmed admins are exempt.
- **`/search` results no longer include `removalReason`** (use `GET /api/loos/:id`).
- **Proximity coordinates** are rounded to 5 decimal places (about 1 m) before the query, so `distance` can differ by up to a metre from the unrounded point.

### Breaking changes for REST API writers (S2 write safety)

These apply to `POST /api/loos` and `PUT /api/loos/:id` for every caller except confirmed admins (`access:admin`), unless a line says otherwise:

- **Ids** (everyone, reads too): every loo id (path, `?ids=`, `exclude`, body `id`, `areaId`, `duplicateOf`) must be 24 hex characters (upper case is lower-cased); anything else is a 400. For non-admins, a `POST` with an `id` is a 400 `id_not_allowed`, and a `PUT` to an unknown id is a 404 (it no longer creates the loo).
- **Removal fields**: `active` or `removalReason` in the body is a 400 `admin_only_fields`; use `POST /api/loos/:id/report` and `/restore`. `location: null` is a 400 `location_required`.
- **Location**: a location anywhere in the world is accepted (lat -90 to 90, lng -180 to 180, as before), but a new loo, or a changed location, at exactly 0,0 ("Null Island", what an unset or broken location produces) is a 400 `location_invalid`.
- **Queued instead of applied** (202 `{queued: true, id, reason}`): a move of more than 50 m (`large_move`), an account's removals and moves past `ACCOUNT_DAILY_CAP` in 24 hours (`daily_cap`), and every write while the kill switch is in `queue` mode (`queue_mode`).
- **Kill switch**: while `write_mode` is `read-only`, every write under `/api/loos` (admins included) is a 503 `read_only` with `Retry-After: 300`. See [docs/runbooks/kill-switch.md](../../docs/runbooks/kill-switch.md).

### Admin UI

| Endpoint             | Method   | Description     |
| -------------------- | -------- | --------------- |
| `/admin`             | GET      | Admin dashboard |
| `/admin/loos`        | GET      | Loo management  |
| `/admin/loos/create` | GET/POST | Create loo form |
| `/admin/loos/:id`    | GET/POST | Edit loo form   |
| `/admin/users`       | GET      | User management |
| `/admin/dataset/regenerate` | POST | Run the dataset export now (guarded: not within 5 min of another run) |
| `/admin/login`       | GET      | Login page      |

See [API Documentation](docs/openapi.json) for OpenAPI spec.

### Legacy GraphQL compatibility endpoint

`/api/graphql` serves the old `www.toiletmap.org.uk/api` GraphQL API for existing clients: the Flutter app (`GET /api/?query=`), the GraphQL explorer and third parties. The client worker proxies exactly `/api` and `/api/` to it, forwarding no cookies and attaching no token. Code: `src/routes/legacy-graphql/`.

- **Frozen contract.** The schema is the legacy SDL minus the three mutations (and the types and `@auth` directive only they used). No new fields: new capabilities go to REST. Apart from the deliberate deviations listed below, output matches the legacy API byte for byte: field names and nullability, `OpeningTimes` (`null` or 7 days of `[]` / `["HH:MM","HH:MM"]`; the current API's `24:00` is sent as `00:00`), `DateTime` (graphql-iso-date rules), the compressed `loosByGeohash` / `fullLoosByGeohash` strings, status codes, and `"Unexpected error."` masking. Legacy quirks are kept on purpose (for example an unknown `loo` id is an error, `loosByProximity` includes removed loos, `contributors` is ignored). `graphql` is pinned to 16.10.0, the version the legacy API ran, so error messages and introspection match too.
- **Read-only.** Any `mutation` or `subscription` fails validation with `This API is read-only; use the REST API.`
- **Limits.** Depth 8, 250 fields after fragment expansion (`__typename` and introspection fields included), 15 aliases, a per-request cost budget (`statistics` 10, `loos` and `fullLoosByGeohash` 5, ...), 1,000 tokens, 10,000-character queries, 32 KiB bodies, `loos` pages of at most 100, at most 100 `looNamesByIds` ids (and a list is required), `maxDistance` at most 50,000 m, no empty geohash prefix, and at most one `loosByGeohash` / `fullLoosByGeohash` with a prefix shorter than 4 characters per request. The read-only and limit checks run before graphql-js's own validation rules and stop the request on failure, so a document over the limits never reaches the (quadratic) field-overlap check. Requests share the read rate limiter, introspection included; wide reads (`loos`, `statistics`, `fullLoosByGeohash`, a geohash prefix under 4 characters, `loosByProximity` beyond 5000 m) also take the stricter heavy-read limit (20/min per IP, 429 with a GraphQL error). Constants: `src/routes/legacy-graphql/limits.ts`.
- **Headers.** `Deprecation: true` and `Link: <.../api/docs>; rel="deprecation"` on every response; `Sunset` only when `GRAPHQL_SUNSET` (an HTTP-date) is set. Successful `GET ?query=` responses are `public, max-age=60` (like REST proximity) and edge-cached for 60 s, keyed by the re-printed operation plus the variables it declares (not the raw URL, so extra parameters or reformatting cannot bust the cache); POSTs and errors are `no-store`. Every response carries `Vary: Accept`, because the content type follows `Accept`. CORS: `Access-Control-Allow-Origin: *` on GET/POST, preflights answered only for the legacy allow-list (`explorer.toiletmap.org.uk` and friends), never credentials.
- **Usage logging.** One info log per request with the operation name, root fields, a hash of the query shape (literals stripped) and the `Origin`. No IP, user agent or variables are logged for this path. No route logs an IP, user agent or rate-limit key (see "No personal data in logs" in `docs/operations/monitoring.md`).
- **Deliberate deviations from the legacy API** (tell third parties before cutover):
  - Read-only: the three mutations are gone (see above).
  - CORS: simple GET/POST responses send `Access-Control-Allow-Origin: *` without `Access-Control-Allow-Credentials`. Legacy reflected any `Origin` with credentials, so a browser caller using `credentials: "include"` on a simple request is now blocked. No cookies are used, so nothing is lost by sending none.
  - Caching: `public, max-age=60` on successful GETs instead of `public, max-age=0, must-revalidate`.
  - Hardenings that legacy did not have, each of which nulls the whole response (`data: null`, so sibling root fields too): `looNamesByIds` without `idList` (legacy returned every toilet) or with more than 100 ids; `loosByProximity` `maxDistance` above 50,000 m (legacy had no cap); an empty geohash prefix (legacy returned everything); more than one short-prefix geohash field; and the query limits above.
  - Transport: multipart POST bodies get `415` (yoga accepted them for uploads, which this schema never used). `application/json`, `application/graphql+json`, `application/graphql` (raw query) and `application/x-www-form-urlencoded` POSTs are accepted as before. GraphiQL is gone: `GET` with `Accept: text/html` and no query gets the JSON `Must provide query string.` error. Use the REST docs at `/api/docs`.
  - `openingTimes`: the current API's `24:00` closing time is sent as `00:00` (legacy failed the field for those rows; 4 rows in the 2025-11-04 export). `["00:00","24:00"]` therefore becomes `["00:00","00:00"]`, which legacy clients read as open 24 hours. A stored value that fails the current opening-times schema is `null` here (legacy returned `null` plus an error, and `fullLoosByGeohash` still encoded it); the 2025-11-04 export has no such rows.
  - `loosByProximity` drops a loo whose area row has a null name and type (legacy's inner join kept it), and `statistics.areaToiletCount` has one entry per area id (legacy keyed by name, so duplicate names merged and a null name became `"null"`). Live data had no such areas at capture time.
- **Not GraphQL: `POST /api/feedback`.** The Flutter app also posts feedback (form fields) to `www.toiletmap.org.uk/api/feedback` (`lib/model/user_agent_client.dart`). That is the REST feedback route (`src/routes/feedback/`), which the client worker proxies like the website's own form, not part of this endpoint.
- **Sunset plan.** About 12 months after cutover (date not fixed yet). Announce it by setting `GRAPHQL_SUNSET`, contact the known consumers, review usage per operation from the logs at 6 months, remove unused operations, then delete `src/routes/legacy-graphql/` and the client's `/api` route at sunset.
- **Golden fixtures and contract tests.** `test/fixtures/legacy-graphql/` holds responses captured read-only from the live legacy API (see its README). `test/integration/legacy-graphql.contract.spec.ts` seeds the fixture toilets and audit rows into the local test DB and replays every fixture; its header comment lists exactly which fields are normalised and why. `legacy-graphql.http.spec.ts` covers the Flutter request, limits, headers, CORS and mutation rejection. To recapture (only while the legacy API is still live, and only with the owner's go-ahead): `node test/fixtures/legacy-graphql/capture.mjs --dry-run`, then without `--dry-run` (read-only, at most 1 request per second).

### Dataset export

A production-only cron (`17 0 * * *`) publishes every active toilet as JSON and CSV, in the legacy export's exact format, to the `toiletmap-exports` R2 bucket (`EXPORTS` binding): `latest/`, a dated `archive/`, and `latest/manifest.json` (sizes, SHA-256, row count) written last. It refuses to publish an empty dataset or a drop of more than 20% in rows. Admins can run it from the dataset explorer. Preview and dev workers have no bucket or cron. Details, local runs (`wrangler dev --env production --test-scheduled`, then `curl /__scheduled`) and owner setup: [docs/operations/dataset-export.md](docs/operations/dataset-export.md).

## Rate Limiting

The application implements datacenter-level rate limiting via Cloudflare's Rate Limiting API:

| Tier      | Limit       | Scope       | Endpoints          |
| --------- | ----------- | ----------- | ------------------ |
| **Read**  | 100 req/min | Per IP      | Public API reads   |
| **Write** | 20 req/min  | Per User/IP | Create/Update loos |
| **Admin** | 60 req/min  | Per User/IP | Admin operations   |
| **Auth**  | 5 req/min   | Per IP      | Login attempts     |

📚 See [Rate Limiting Documentation](docs/operations/rate-limiting.md) for details.

## Development Commands

| Command                | Description                                            |
| ---------------------- | ------------------------------------------------------ |
| `pnpm dev`             | Full dev stack (Wrangler + Vite + local auth server)   |
| `pnpm dev:api`         | Wrangler + Vite only (use when pointing at real Auth0) |
| `pnpm test:e2e`        | Run integration tests                                  |
| `pnpm typecheck`       | TypeScript type checking                               |
| `pnpm supabase:start`  | Start local PostgreSQL + PostGIS                       |
| `pnpm supabase:stop`   | Stop local database                                    |
| `pnpm prisma:generate` | Regenerate Prisma clients                              |
| `pnpm auth:server`     | Run just the local auth server (port 44555)            |
| `pnpm deploy`          | Deploy to Cloudflare Workers                           |

## Testing

```bash
# Run all integration tests
pnpm test:e2e

# Run specific test file
pnpm vitest run test/integration/loos.read.spec.ts

# Watch mode
pnpm vitest watch
```

Tests use:

- **Vitest** for test runner
- **Local Supabase** for database (PostgreSQL + PostGIS in Docker)
- **Fixtures** for test data creation
- **Full integration** testing (HTTP → Database)

📚 See [Testing Guide](docs/development/testing.md) for details.

## Deployment

### Production Deployment

```bash
# Deploy to Cloudflare Workers
pnpm deploy
```

Deployment checklist:

- [ ] Set `ENVIRONMENT=production` in Cloudflare Workers environment
- [ ] Configure `ALLOWED_ORIGINS` for CORS (exact origins only; never with credentials, never on `/admin`)
- [ ] Set up Auth0 production tenant
- [ ] Configure Cloudflare Rate Limiting bindings
- [ ] Configure `HYPERDRIVE` binding to point to production database (Supabase)
- [ ] Verify custom domain and SSL
- [ ] Create the dataset export bucket once, before the first production deploy of **either** worker (both bind it; the deploy fails without it): `pnpm exec wrangler r2 bucket create toiletmap-exports` (see [Dataset export](docs/operations/dataset-export.md))

### Environment Variables

Required in Cloudflare Workers dashboard. The worker now derives the Auth0 redirect URI from the incoming request origin (so preview deployments Just Work). Keep the legacy `AUTH0_REDIRECT_URI` configured as a fallback/allow-list entry in Auth0.

```bash
ENVIRONMENT=production
ALLOWED_ORIGINS=https://www.toiletmap.org.uk,https://toiletmap.org.uk
AUTH0_ISSUER_BASE_URL=https://your-tenant.auth0.com/
AUTH0_AUDIENCE=https://www.toiletmap.org.uk/api
AUTH0_CLIENT_ID=production_client_id
AUTH0_CLIENT_SECRET=production_client_secret
# Optional fallback; runtime detects the origin automatically
# AUTH0_REDIRECT_URI=https://www.toiletmap.org.uk/admin/callback
AUTH0_SCOPE=openid profile email offline_access roles access:admin
AUTH0_PROFILE_KEY=name
```

📚 See [Deployment Guide](docs/onboarding/workflows.md) for detailed instructions.

## Contributing

We welcome contributions! Please see:

- [Onboarding Guide](docs/onboarding/overview.md) - Comprehensive project overview
- [Architecture Overview](docs/architecture/overview.md) - System architecture
- [Testing Guide](docs/development/testing.md) - How to test changes

## License

MIT License

## Acknowledgments

- Built by [Public Convenience Ltd](https://github.com/public-convenience-ltd)
- Powered by [Cloudflare Workers](https://workers.cloudflare.com/), [PostGIS](https://postgis.net/), and [Auth0](https://auth0.com/)
- Data contributed by the community

## Support

- **Documentation**: [docs/](docs/)
- **Issues**: [GitHub Issues](https://github.com/public-convenience-ltd/toiletmap-server/issues)
- **API Docs**: [OpenAPI Spec](docs/openapi.json)
