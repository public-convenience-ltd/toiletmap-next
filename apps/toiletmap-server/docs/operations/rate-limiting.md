# Rate limiting

The server uses Cloudflare's Workers rate limiting bindings. Counters are kept per Cloudflare
location, not worldwide. Limiters are defined in `src/middleware/cloudflare-rate-limit.ts`;
the numbers are the `ratelimits` blocks in `wrangler.jsonc`.

## Limits

| Limiter | Binding | Limit | Key | Applies to |
| --- | --- | --- | --- | --- |
| `read` | `RATE_LIMIT_READ` | 400/min | IP | Every `/api/*` request but the API docs, legacy GraphQL included |
| `write` | `RATE_LIMIT_WRITE` | 20/min | User | Signed-in loo writes |
| `write-ip` | `RATE_LIMIT_WRITE` | 20/min | IP | Signed-in loo writes, across accounts |
| `feedback` | `RATE_LIMIT_WRITE` | 20/min | IP | `POST /api/feedback` |
| `geocode` | `RATE_LIMIT_WRITE` | 20/min | IP | `GET /api/geocode` without `mode=suggest` (may reach Nominatim) |
| `heavy-read` | `RATE_LIMIT_WRITE` | 20/min | IP | Heavy reads (below) |
| `anon-write` | `RATE_LIMIT_ANON_WRITE` | 1/min | User, or IP for an anonymous verify | Writes that are queued for moderation, and non-direct verifies |
| `admin` | `RATE_LIMIT_ADMIN` | 60/min | IP | Every `/admin/*` request |
| Nominatim budget | `RATE_LIMIT_ADMIN` | 60/min | The fixed key `nominatim` | Every Nominatim call, shared by all isolates in a location |
| `auth` | `RATE_LIMIT_AUTH` | 5/min | IP | `/admin/login` and `/admin/callback` |

Notes:

- Limiters on one binding share its limit but use their own key prefix, so feedback never eats
  into an edit budget.
- The `admin` limiter runs before sign-in is checked, so it is keyed by IP.
- **Heavy reads**: `/search` with `limit` over `HEAVY_SEARCH_LIMIT` or skipping more than
  `HEAVY_SEARCH_OFFSET` rows, geohash prefixes of
  `MIN_GEOHASH_PREFIX_LENGTH`, `/proximity` beyond `HEAVY_PROXIMITY_RADIUS`, and wide legacy
  GraphQL queries. Cache hits count too. Confirmed admins skip it on REST routes. The website
  (including `/explorer`, `EXPLORER_PAGE_SIZE` rows a page) and the Flutter app never reach it.
- **Geocoding** also has a per-isolate limit of 1 Nominatim request every
  `NOMINATIM_INTERVAL_MS` (a second), with one queued.
  More answer 503 `geocoder_busy`.
- `/health/*`, `GET /` and the API docs (`/api/docs`, `/api/docs/openapi.json`) are not limited.
- The IP is `cf-connecting-ip`. `X-Forwarded-For` is never used. An IPv6 address is keyed by
  its /64 (`rateLimitIpKey`), so every address in one /64 shares a bucket; IPv4 is keyed whole.
- Every limiter fails open: if its binding is missing or throws, the request goes through and
  the error is logged.
- No limiter logs its key. "Rate limit exceeded" names only the limiter, path and method.
- A 429 body is `{message, error: "rate_limit_exceeded"}`.

## Namespaces

| Binding | Production | Preview |
| --- | --- | --- |
| `RATE_LIMIT_READ` | 1000 | 2000 |
| `RATE_LIMIT_WRITE` | 1001 | 2001 |
| `RATE_LIMIT_ADMIN` | 1002 | 2002 |
| `RATE_LIMIT_AUTH` | 1003 | 2003 |
| `RATE_LIMIT_ANON_WRITE` | 1004 | 2004 |

Workers bound to the same namespace id share counters, across the Cloudflare account. So
previews have their own ids and never spend production's limits. All previews share the
preview ids. The client uses 3000 (production) and 3001 (preview) for `CMS_OAUTH_RATE_LIMIT`.
Never reuse an id in another deployed environment. (Development reuses 3000 to 3004, below:
that is safe only because `wrangler dev` simulates the limiters locally and never deploys
them.) `test/unit/wrangler-config.test.ts` checks the
server's ids; nothing checks the client's.

Two effects of the split:

- The Nominatim budget exists once for production and once for all previews, so the account
  can send Nominatim up to about 2 requests a second.
- A preview client calls its server over `PUBLIC_API_URL`, not a service binding, so per-IP
  limits on a preview see the client worker's address. All visitors of a preview share one
  bucket.

## Local development and tests

`env.development` binds the same five limiters (ids 3000 to 3004), which `wrangler dev`
simulates locally. Their limits are far above production's, so Playwright never hits them.
Lower one for a while to see a 429. A missing binding logs "Rate limiter binding not found"
once per isolate. Tests use allow-all limiters (`buildTestEnv`). Limiter keys are tested in
`test/unit/rate-limit-keys.test.ts` and `packages/auth/src/rate-limit-ip.test.ts`.
