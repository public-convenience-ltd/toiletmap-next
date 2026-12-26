# toiletmap-server

The Toilet Map API and admin, as one Cloudflare Worker: Hono, Prisma, and Postgres with
PostGIS on Supabase, reached through Hyperdrive. How it fits with the rest:
[docs/architecture.md](../../docs/architecture.md).

## Run it

From the repository root: `pnpm bootstrap` once, then `pnpm dev` (server and client), or this
package's `pnpm dev` for the server alone. The API and `/admin` are on http://localhost:8787
and a mock Auth0 on http://127.0.0.1:44555. Full steps:
[README](../../README.md#run-it-locally).

## Scripts

| Script | What it does |
| --- | --- |
| `pnpm dev` | The mock Auth0 (reuses one already running), the admin asset watcher (`dev:client`) and `wrangler dev --env development` (`dev:server`) |
| `pnpm build` | Admin assets, Prisma client and worker bundle |
| `pnpm prisma:generate` | Both Prisma clients (Workers and Node) |
| `pnpm supabase:start` / `supabase:stop` / `supabase:reset` | Local database |
| `pnpm test` | All tests: the unit project, then integration (`scripts/test.sh`; [testing](../../docs/testing.md)) |
| `pnpm test:unit [file]` | Unit tests (`test/unit/`); no database or Docker |
| `pnpm test:integration [file]` | Integration and admin tests (`test/integration/`, `test/admin/`); need the local database |
| `pnpm typecheck`, `pnpm typecheck:test` | Type checks for `src/` (the admin island with `tsconfig.island.json`), and for tests and scripts |
| `pnpm check` | `prisma:generate`, `cf-typegen` and `build:client`, then both type checks and a dry-run deploy |
| `pnpm auth:server` | The mock Auth0 alone ([local sign-in](../../docs/auth.md#local-development)) |
| `pnpm token:issue` | A bearer token from the running mock Auth0 (`pnpm -s` keeps pnpm's banner out of `$(…)`) |
| `pnpm docs:generate` | Regenerates `docs/openapi.json` from `src/docs/` (`test/unit/openapi-json.test.ts` fails while it is stale, including after a change to a schema it documents) |
| `pnpm api:baseline` | Rewrites the stable API baseline ([compatibility](#compatibility)); only for a deliberate change |
| `pnpm cf-typegen` | Writes `worker-configuration.d.ts` (gitignored) from `wrangler.jsonc`, ignoring `.env` and `.dev.vars` so it matches CI. The type checks need it: `pnpm bootstrap` and the root `pnpm typecheck` run it; run it yourself after changing `wrangler.jsonc` |
| `pnpm run deploy` | `wrangler deploy --env production`. Normally CI does this ([deployment](../../docs/deployment.md)). |

## API

The reference is Swagger UI at `/api/docs` on a running server, built from
`src/docs/openapi.ts` (also saved as [docs/openapi.json](docs/openapi.json)). Paths and
operations are written there. The request and response schemas, and the query and path
parameters, are generated (`src/docs/components.ts`) from the Zod schemas the routes validate
with and the response schemas each body is checked against with `satisfies` (in
`@toiletmap/api-contract` when the site reads it), so their descriptions and examples live on
those schemas (`.describe()`, `.meta()`). No component is written by hand, and only the
parameters JSON Schema cannot describe are. `test/unit/openapi-schemas.test.ts` fails on any
other (`HAND_WRITTEN_COMPONENTS`, `HAND_WRITTEN_PARAMETERS`), and checks each route's
documented body and parameters against the schemas it validates with.

| Group | Routes |
| --- | --- |
| Health | `GET /health/live`, `GET /health/ready` (503 `degraded` when the database fails), `GET /` |
| Loos, read | `GET /api/loos/:id`, `?ids=`, `/dump`, `/updates`, `/geohash/:prefix`, `/proximity`, `/search`, `/statistics`, `/:id/reports`, `/write-access` |
| Loos, write | `POST /api/loos`, `PUT /api/loos/:id`, `POST /api/loos/:id/report`, `/restore`, `/verify` |
| Other | `GET /api/areas`, `POST /api/feedback`, `GET /api/geocode`, `GET /api/contributions` (the signed-in caller's own; [attribution](../../docs/write-safety.md#attribution)) |
| Legacy | `GET`/`POST /api/graphql` (below) |
| Admin | `/admin/*`, server-rendered; routes in `src/admin/index.tsx` ([below](#admin)) |

Who may write, and when a write is queued: [docs/write-safety.md](../../docs/write-safety.md).
Rate limits: [docs/operations/rate-limiting.md](docs/operations/rate-limiting.md).

### Compatibility

Third parties may use the read API; the dataset export (`/dataset` on the site) is the route
for bulk use. The site's `/developers` page introduces it
(`apps/toiletmap-client/src/pages/developers.astro`). Each operation in the OpenAPI document
carries `x-stability`, set in `operationStability` (`src/docs/config.ts`):

- **stable**: the public reads (`GET /api/loos/{id}`, `?ids=`, `/geohash/{geohash}`,
  `/proximity`, `/search`, `/statistics`, and `GET /api/areas`). Anyone may rely on them.
- **internal**: the site's own. Every write, `/dump`, `/updates`, `/{id}/reports`,
  `/write-access`, `/api/contributions`, `/api/geocode` (it relays to Nominatim, whose usage
  policy does not let us offer it on) and the health checks. They may change in any release.
- **frozen**: kept as they are for the installed app: `POST /api/feedback` and the
  [legacy GraphQL endpoint](#legacy-graphql-compatibility-endpoint).

**Breaking**, for a stable operation: removing or renaming an operation, parameter, response
field or response header; making something required, including credentials; refusing input
that was accepted; changing a field's type, format or meaning, or a parameter's default; adding
a new shape to a response field; removing a documented status. **Additive** changes (a new
operation, optional parameter, response field or header, enum value, error status or `error`
code) can ship at any time, so clients must ignore fields they do not know. Error statuses and
the error body's `message` field are kept.

A breaking change gets 90 days' notice: the operation sends `Deprecation`, `Link` (to what
replaces it) and `Sunset` headers. Nothing sends them yet; the pull request that starts a
notice period adds them. The incompatible shape ships beside the old one, as a new operation
or under `/api/v2/...`, never in place. The one exception: a change that stops abuse, protects
privacy or protects the database may tighten input at once.

`test/unit/api-compatibility.test.ts` requires `test/fixtures/api-compat/stable-surface.json`
to equal the stable operations' facts exactly, so every change to them, additive or not, needs
`pnpm api:baseline` and shows in the diff. A diff that only adds lines is additive. One that
removes or changes a line is a break, and the test names it: it needs the notice period, or
the exception, stated in the pull request. The checker is strict: some changes it names are
harmless, such as a looser input pattern, an input widened from `integer` to `number`, or an
output field that can no longer be null. For those, regenerate the baseline and say in the
pull request why it is not a break. Never rewrite the baseline just to make the test pass.

**Internal operations** change across two deploys: the server deploys before the site
([deployment](../../docs/deployment.md#what-runs-on-merge-in-order)), and open tabs keep
running the old site code. So add the new shape, switch the site to it, and remove the old one
in a later pull request. If the `/dump` tuple changes, bump `MAP_CACHE_SCHEMA_VERSION`
(`apps/toiletmap-client/src/api/mapCache.ts`).

### Adding an operation

1. Zod schemas for the input in `src/routes/<area>/schemas.ts`, and for the response in
   `@toiletmap/api-contract` if the site reads it.
2. A thin route: `validate()`, one service call, return its result. A new router is mounted
   in `src/app.ts`.
3. The operation in `src/docs/openapi.ts` and its stability in `operationStability`, then
   `pnpm docs:generate`. A stable one also needs `pnpm api:baseline`
   ([above](#compatibility)).
4. A write goes through the [write pipeline](../../docs/write-safety.md).
   `test/unit/write-routes.test.ts` fails until the new route is reviewed and listed.
5. If the browser calls it outside `/api/loos`, allow its path in the site's proxy
   (`apps/toiletmap-client/src/server/proxy.ts`,
   [API proxy](../toiletmap-client/docs/security.md#api-proxy)).
6. Integration tests in `test/integration/<area>.spec.ts` (`readContract` checks a body
   against its schema), and a row in [read caching](../../docs/architecture.md#read-caching)
   for a GET.

### Adding a field to a toilet

A yes/no field, such as `babyChange`, touches the database, the server and the site. The typecheck
finds most of the places to change, but **not** the ones marked ⚠: nothing fails if you forget
those. Search the code for `babyChange` and `baby_change` to see a finished field.

**Database**

1. Add a nullable column in a migration and to `prisma/schema.prisma`
   ([migrations](../../docs/deployment.md#migrations)), then run `pnpm prisma:generate`. `null`
   means unknown.
2. ⚠ Add the column to the list of columns put back in
   [`revert-by-account.sql`](../../docs/runbooks/sql/revert-by-account.sql). Without it, a revert
   leaves the vandal's value.

**Server**

3. Add the field to `LooCommonSchema` in `packages/api-contract/src/loo.ts` (what the API sends)
   and to the write fields in `src/routes/loos/schemas.ts` (what it accepts).
4. Run this package's `pnpm typecheck` and fix what it names, until it passes: in
   `src/services/loo/`, `toiletsRowShape` (`types.ts`), `BASE_COLUMNS` (`sql.ts`),
   `mapSharedLooFields` (`mappers.ts`) and `MUTATION_COLUMNS` (`mutation.ts`); and the review
   queue's `FIELD_LABELS` (`src/admin/pages/pending/format.ts`). `pnpm typecheck:test` then names
   the test fixtures.
5. ⚠ Add it to `TRI_STATE_FIELDS` in that same `format.ts`. Without it, the queue shows `true`
   and `None` instead of "Yes" and "Not known".
6. ⚠ Show it on the admin's toilet page (`src/admin/pages/loos/detail.tsx`). For its history, add
   a label to `diffLabelMap` (`src/admin/utils/diff-format.ts`) if the column name does not read
   well.

**Site**

7. Run `pnpm --filter toiletmap-client typecheck` and fix what it names: the label, icon and
   description in `apps/toiletmap-client/src/api/looFeatures.ts`, and `PageLooSchema` in
   `apps/toiletmap-client/src/server/loadLoo.ts`.
8. ⚠ To ask for it in the add and edit form, add it to `TRI_STATE_FIELDS` in
   `apps/toiletmap-client/src/components/LooForm/payload.ts`. The typecheck then names
   `FIELD_LABELS` and the review sheet's `FIELD_ORDER`. ⚠ It does not name the form's own
   `FIELD_ORDER` or the question itself, both in `LooForm.tsx`: without the question, every new
   toilet is sent with the field as `null`.
   Two tests that list a new toilet's whole payload then need it too (`payload.test.ts` and
   `LooForm.test.tsx`).
9. ⚠ Show it in the details panel: `getFeatureGroups` in
   `apps/toiletmap-client/src/components/ToiletDetailsPanel/format.ts`.
10. ⚠ Add it to `AMENITIES` in `apps/toiletmap-client/src/utils/looSeo.ts`, which feeds the
    toilet page's description and structured data for search engines.

**API documents**

11. Run `pnpm docs:generate`, then `pnpm api:baseline`. Both diffs must only add lines
    ([compatibility](#compatibility)).

**Leave alone, or decide first**

- Legacy GraphQL is frozen: never add the field there.
- The dataset export is an allowlist, so the field is not in it. Adding it publishes it, and
  changes a file format other people rely on: agree that first.
- Search filters, the map's filter bits (`FILTER_BITS`), statistics and the explorer are each a
  separate choice. Browsers keep saved map tuples, which would lack a new filter bit, so bump
  `MAP_CACHE_SCHEMA_VERSION` with it.

### API input limits

These apply to every caller. Constants are in `src/common/constants.ts`, or in
`packages/api-contract/src/limits.ts` when the site uses them too (`MAX_SEARCH_OFFSET`).

- Unknown query parameters on `GET /api/loos*` are a 400, so a cache-buster such as `?_=123`
  is refused; `GET /api/loos/:id` does not check its query yet. An unknown body field on a loo
  write or `POST /api/feedback` is a 400 too.
- An empty query value (or only whitespace) counts as absent for the `/search` filters, the
  `true`/`false` flags and the numbers: it takes the default, and a blank `lat` or `lng` is a
  400. Numbers are written in decimal, with an optional sign, fraction and exponent
  (`queryNumber` in `src/common/schemas.ts`); hexadecimal, binary and octal are refused.
- Loo ids are 24 hex characters everywhere (`LOO_ID_PATTERN`); upper case is lower-cased.
- Geohash prefixes are `MIN_GEOHASH_PREFIX_LENGTH` to `MAX_GEOHASH_PREFIX_LENGTH` base32
  characters.
- `?ids=` takes at most `MAX_IDS_PER_REQUEST` distinct ids.
- `/search`: `limit` at most `MAX_SEARCH_LIMIT`, and `(page - 1) * limit` at most
  `MAX_SEARCH_OFFSET`. `area=` is one area by exact name (case-insensitive); `areaName=`
  matches part of a name. Results leave out `removalReason` for every caller (the other loo
  reads keep it). Anonymous answers are cached for `SEARCH_CACHE_SECONDS`.
- `/statistics`: counts for the whole dataset and each area, for the website's `/explorer`,
  and `featureAnswers`: each feature's active toilets split into yes, no and unknown, for the
  whole dataset, each area and `unassigned`. No parameters; aggregates only; cached for
  `STATISTICS_CACHE_SECONDS` (`src/routes/loos/index.ts`). Not a heavy read.
- `/proximity`: `radius` at most `MAX_PROXIMITY_RADIUS`. Coordinates are rounded to
  `PROXIMITY_COORDINATE_DECIMALS` places (about 1 m) first.
- [Heavy reads](docs/operations/rate-limiting.md#limits) take a stricter per-IP limit as well.
- Loo write bodies are capped at `LOO_WRITE_BODY_MAX_BYTES` (`src/routes/loos/index.ts`).
- Text lengths: `LOO_NAME_MAX_LENGTH`, `LOO_TEXT_MAX_LENGTH`, `REPORT_DETAILS_MAX_LENGTH`,
  `SEARCH_TEXT_MAX_LENGTH`, `GEOCODE_QUERY_MIN_LENGTH` and `GEOCODE_QUERY_MAX_LENGTH`, and the
  `FEEDBACK_*` lengths.

### Geocoding

`GET /api/geocode` (`src/services/geocode/geocode.ts`) uses postcodes.io and OpenStreetMap's
Nominatim. Nominatim's [usage policy](https://operations.osmfoundation.org/policies/nominatim/)
sets these rules:

- `mode=suggest` (search as you type) only asks postcodes.io, never Nominatim. Nominatim
  forbids autocomplete.
- The client types ahead only for postcode-shaped input. Places are searched on Enter
  (`apps/toiletmap-client/src/hooks/usePlaceSearch.ts`).
- Nominatim results carry `attribution` (OpenStreetMap, ODbL). The UI must show it.
- Every upstream call sends the fixed `GEOCODER_USER_AGENT`.
- The query is never logged.
- Results are not for other applications. With `SITE_PROXY_SECRET` set (both workers;
  [deployment](../../docs/deployment.md#where-secrets-live)) the server answers only the site's
  worker, and refuses anyone else (403 `forbidden`) before the cache, the `geocode` limit and
  Nominatim; only the shared read limit comes first (`src/middleware/require-site-proxy.ts`). The site's proxy forwards a search only from its
  own pages.

### Legacy GraphQL compatibility endpoint

`/api/graphql` serves the legacy `www.toiletmap.org.uk/api` GraphQL API for existing callers:
the Flutter app (`GET /api/?query=`), the legacy explorer and third parties. The client worker
proxies exactly `/api` and `/api/` to it, with no cookies and no token. Code:
`src/routes/legacy-graphql/`.

- **Frozen.** The schema is the legacy SDL without its three mutations. No new fields: new
  features go to REST. Apart from the deviations below, output matches the legacy API byte
  for byte, legacy quirks included. `graphql` is pinned to the version legacy ran, so error
  messages and introspection match too.
- **Read-only.** Any `mutation` or `subscription` fails with
  `This API is read-only; use the REST API.`
- **Limits.** Depth, field count, aliases, a cost budget, tokens, query and body size, page
  sizes and a `maxDistance` cap, all in `src/routes/legacy-graphql/limits.ts`. They run before
  graphql-js validation. Requests take the read rate limit; wide reads also take the
  heavy-read limit (429 with a GraphQL error).
- **Headers.** `Deprecation: true` and a `Link` to `/api/docs` on every response; `Sunset`
  only when `GRAPHQL_SUNSET` (an HTTP-date) is set. Successful `GET ?query=` responses are
  `public, max-age=60` and edge-cached, keyed by the parsed operation and its variables.
  POSTs and errors are `no-store`. `Vary: Accept` on every response. CORS:
  `Access-Control-Allow-Origin: *`, preflights only for the legacy allow-list, never
  credentials.
- **Usage logging.** One info line per request ("Legacy GraphQL request") with the operation
  name, root fields, a hash of the query shape and the `Origin`, labelled as the usage counter
  stores them (below). No IP, user agent, variables or other free text.
- **Usage counter.** In production each request also writes one data point to the Workers
  Analytics Engine dataset `toiletmap_legacy_graphql` (binding `LEGACY_GRAPHQL_USAGE`,
  `usage-counter.ts`). `index1` is the operation name, or the sorted root fields when it has
  none. Blobs 1 to 6: operation name, sorted root fields (`?` for one the schema lacks),
  `Origin` scheme and host (`none` when absent, `ip` for an IP address), method, `ok` or
  `error`, and the query shape hash. The shape hash ignores literal values and list lengths,
  so it tells the Flutter app's `loosByProximity` (shape `bdd1f39a`, no `Origin`) apart from
  other callers of the same field. Rate-limited requests, CORS preflights and browser-cached
  GETs are not counted. Dev, tests and previews have no binding and count nothing. Analytics
  Engine keeps three months of data, so export anything needed for a longer trend. Query it
  with an API token that has Account Analytics Read (top operations, origins and shapes over
  30 days):

  ```sh
  curl "https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/analytics_engine/sql" \
    --header "Authorization: Bearer $API_TOKEN" --data "
  SELECT index1 AS operation, blob3 AS origin, blob6 AS shape,
    SUM(_sample_interval) AS requests,
    SUM(if(blob5 = 'error', _sample_interval, 0)) AS errors
  FROM toiletmap_legacy_graphql
  WHERE timestamp > NOW() - INTERVAL '30' DAY
  GROUP BY operation, origin, shape
  ORDER BY requests DESC
  LIMIT 50"
  ```
- **Deliberate deviations from the legacy API** (tell third parties before cutover):
  - Read-only: the three mutations are gone.
  - CORS: simple GET and POST responses send `Access-Control-Allow-Origin: *` without
    `Access-Control-Allow-Credentials`. Legacy reflected any `Origin` with credentials, so a
    browser caller using `credentials: "include"` is now blocked. No cookies are used.
  - Caching: `public, max-age=60` on successful GETs instead of
    `public, max-age=0, must-revalidate`.
  - New limits that legacy lacked. Each nulls the whole response (`data: null`):
    `looNamesByIds` without `idList` (legacy returned every toilet) or with more than 100 ids;
    `loosByProximity` `maxDistance` above 50,000 m; an empty geohash prefix; more than one
    short-prefix geohash field; and the query limits above.
  - Transport: multipart POST bodies get 415. JSON, `application/graphql+json`,
    `application/graphql` and form-encoded POSTs work as before. GraphiQL is gone: a
    `GET` with `Accept: text/html` and no query gets the JSON `Must provide query string.`
    error.
  - `openingTimes`: the current API's `24:00` closing time is sent as `00:00` (legacy failed
    the field for those rows), so `["00:00","24:00"]` becomes `["00:00","00:00"]`, which
    legacy clients read as open 24 hours. A stored value that fails the current schema is
    `null`.
  - `reportsForLoo` returns at most the newest `MAX_HISTORY_ROWS` reports (legacy returned all).
  - `loosByProximity` drops a loo whose area has a null name and type, and
    `statistics.areaToiletCount` has one entry per area id (legacy keyed by name).
- **Not GraphQL:** the Flutter app also posts feedback to `www.toiletmap.org.uk/api/feedback`.
  That is the REST feedback route, which the client proxies.
- **Sunset.** About 12 months after cutover (no date yet). Set `GRAPHQL_SUNSET`, contact the
  known callers, review usage from the counter above, then delete
  `src/routes/legacy-graphql/` and the client's `/api` route.
- **Contract tests.** `test/fixtures/legacy-graphql/` holds responses captured from the live
  legacy API (see its README). `test/integration/legacy-graphql.contract.spec.ts` replays every
  fixture; `legacy-graphql.http.spec.ts` covers the Flutter request, limits, headers, CORS and
  mutation rejection. Recapture only while legacy is live, with the owner's agreement:
  `node test/fixtures/legacy-graphql/capture.mjs --dry-run`, then without `--dry-run`.

## Admin

`/admin` is server-rendered with `hono/jsx`; the routes are in `src/admin/index.tsx`. Who may
open it: [admin access](../../docs/auth.md#admin-access).

- **Islands.** Interactive parts are `hono/jsx/dom` islands (`*.client.tsx`).
  `vite.config.client.ts` bundles them into `public/admin/`, served from `ASSETS`. They
  import no Zod, directly or through another module: `test/unit/admin-island-imports.test.ts`
  fails if they do. Their types come from the server with `import type` (the page config
  from `loosPageConfig()`, search results from `@toiletmap/api-contract`).
  `tsconfig.island.json` checks them as the browser build sees them: DOM and ES2020 only,
  no Node or Workers types, and `hono/jsx/dom` for every file they reach. The admin's
  [strict CSP](../toiletmap-client/docs/security.md#the-server-worker) allows no inline script, so
  give an island its data in a `type="application/json"` block.
- **Styling.** The admin looks like the site. `src/admin/styles.ts` imports the design
  system's `fonts.css` (Open Sans, built into `public/admin/fonts/` with its licence,
  `open-sans-LICENSE.txt`), its `stylesheet.css` and `src/admin/styles/admin.css` (page
  layout; use the design tokens, and name any fixed size as a `:root` property). The font files
  keep fixed names, like `styles.css`, so they get Cloudflare's
  default static-asset caching (`public, max-age=0, must-revalidate` with an ETag): each
  admin page load revalidates them. The design system's components are Preact, so `src/admin/components/ds.tsx` holds Hono JSX copies of
  the ones the admin uses. `test/unit/admin-ds.test.ts` fails on a class the stylesheets do
  not define. Icons and the logo are copied from the client at build time, so a change to
  either redeploys the server. Pages have no `<style>` blocks or icon fonts. The only
  third-party load is the OpenStreetMap embed (`src/admin/utils/osm-embed.ts`): on a toilet's
  page, and in the review queue under "Show on a map", where the browser defers it
  (`loading="lazy"` in a closed `<details>`); with scripting off it loads with the page.
- **Links to the site.** The admin has no forms for toilets. `siteUrl()`
  (`src/admin/utils/site-url.ts`) builds links to the site's add, edit, remove and restore
  pages, and the review queue's links to a spot on the map, from the var `PUBLIC_SITE_URL`:
  `http://localhost:4321` in development, the branch's own client in a preview (set by
  `deploy-preview.yml`) and the production client otherwise.
  Without a valid value the links are hidden. The two workers keep separate sessions, so an
  admin may need to sign in on the site too.
- **Feedback** is deleted from its list, `/admin/feedback`: a `<details>` form posts
  `confirm=delete` to `POST /admin/feedback/:id/delete`.
- **Overview.** The toilet list is `/admin/loos`. `/admin` opens on aggregate figures from `InsightsService`
  (`src/services/insights/`): what needs doing, map health, recent activity and the areas
  most likely to be out of date. It reads no per-person data, and
  `test/integration/insights.spec.ts` checks none reaches the page. To find what one person
  did, use the SQL in the [erase](../../docs/runbooks/erase-contributor.md) and
  [revert](../../docs/runbooks/revert-by-account.md) runbooks.

## Dataset export

A production-only cron publishes every active toilet as JSON and CSV to R2, in the legacy
export's format. See [docs/operations/dataset-export.md](docs/operations/dataset-export.md).

## More

- Logs and health checks: [docs/operations/monitoring.md](docs/operations/monitoring.md).
- Deploys, secrets and rollback: [docs/deployment.md](../../docs/deployment.md).
- Issues: https://github.com/public-convenience-ltd/toiletmap-next/issues
