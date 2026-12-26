# Security headers, API proxy, legacy redirects and sign-in

The client worker's response headers and Content Security Policy (CSP), its `/api/*` proxy,
the redirects from legacy URLs, and how sign-in returns people to their page.

## Headers

Every response gets these:

| Header | Value |
| --- | --- |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains`. Production only (`ENVIRONMENT=production` over HTTPS; static assets need `pnpm build:production`). No `preload`. |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` (`same-origin` on `/cms`) |
| `Permissions-Policy` | `geolocation=(self)` for "Find a toilet near me"; everything else listed is `()`. |
| `X-Frame-Options` | `DENY`, with CSP `frame-ancestors 'none'` |
| `Cross-Origin-Opener-Policy` | `same-origin`. `/cms` gets `same-origin-allow-popups` for its GitHub sign-in popup; `/api/cms-oauth/*` gets none. |
| `Reporting-Endpoints` | `csp="/api/csp-report"` |
| CSP | Below. A route that sets its own CSP keeps it (the CMS OAuth popup pages). |

There are two delivery paths, because static assets never run the worker:

- **Worker responses** (the map, toilets, forms, `/contact`, `/dataset` and its files, the
  API proxy, redirects): `src/middleware.ts` adds the headers. It never reads the body, and
  only adds headers a response lacks, so the dataset files keep their own caching and CORS
  headers.
- **Static assets** (prerendered pages, `/cms`, `/_astro/*`, images): the build writes
  `_headers` rules. A catch-all `/*` rule goes first and the `/cms` rules last.

`astro dev` sends every page through the middleware and ignores `_headers`, so `/cms` has no
headers in dev.

### The server worker

The API and `/admin` set their own headers
(`apps/toiletmap-server/src/middleware/security-headers.ts`): the same HSTS (production and
previews, no `preload`), `X-Frame-Options: DENY`, `nosniff` and an enforced CSP. The policy is
strict: `script-src 'self'`, no inline script or styles, `object-src 'none'`,
`frame-ancestors 'none'`, and forms only to itself and the Auth0 sign-in. It allows just what
the admin loads: its own `/admin/*` files (Open Sans included) and an OpenStreetMap embed. Only the
Swagger UI page (`/api/docs`) gets a looser policy, for its inline script and jsDelivr files.
So an admin page must not use an inline `<script>`, `style=""` or `on...=""` attribute:
`apps/toiletmap-server/test/admin/content-security-policy.spec.ts` checks.

## CSP in one page

| File | Role |
| --- | --- |
| `src/server/csp/securityHeaders.ts` | The header values and both policies; `SITE_CSP_ENFORCED`, `CMS_CSP_ENFORCED`; `REMOTE_IMAGE_ORIGINS` |
| `src/server/csp/inlineScripts.ts` | SHA-256 hashes of every inline script the site may ship |
| `src/utils/shareButtonScript.ts` | The blog share button's inline script |
| `src/middleware.ts` | Adds headers to worker-rendered responses |
| `src/integrations/securityHeaders.ts` | Build step: writes `dist/client/_headers`; fails on an unknown inline script in a prerendered page |
| `src/server/csp/staticSecurityHeaders.ts` | The `_headers` rules and Cloudflare's limits on them |
| `src/server/csp/cspReport.ts`, `src/pages/api/csp-report.ts` | Receives violation reports and logs them |

Rules:

- A new inline script must be added to `src/server/csp/inlineScripts.ts`. The build catches one
  on a prerendered page; `e2e/csp.spec.ts` catches one on a worker-rendered page.
- A new remote image host goes in `REMOTE_IMAGE_ORIGINS`. `src/contentImages.test.ts` fails
  for a content image on any other host; otherwise copy it into `public/images/uploads`.
- `astro` is pinned to 7.4.7. `inlineScripts.ts` hashes Astro's prebuilt island and directive
  scripts, and 7.4.9 removed those files. `renovate.json` holds the pin until
  `inlineScripts.ts` is ported.
- `public/_headers` must not have rules for `/*`, `/cms` or `/cms/*`: a later rule for the
  same path replaces the generated one. The build fails if it does, and also on any line over
  Cloudflare's length limit (`MAX_HEADERS_LINE_LENGTH`), which Cloudflare would drop silently.

### The site policy

```
default-src 'self';
script-src 'self' <hashes from inlineScripts.ts>;
style-src 'self' 'unsafe-inline';
img-src 'self' data: blob: https://tile.openstreetmap.org <REMOTE_IMAGE_ORIGINS>;
font-src 'self' data:;
connect-src 'self';                 (astro dev adds ws: wss:)
worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self';
frame-ancestors 'none';
report-uri /api/csp-report; report-to csp
```

- No `'unsafe-inline'` or `'unsafe-eval'` for scripts. Hashes are never taken from a
  response, so an injected `<script>` is blocked. Hashes were chosen over nonces because
  prerendered pages cannot carry a per-request nonce.
- Styles need `'unsafe-inline'`: Leaflet, Preact and Astro set inline styles.
- Fonts are this origin's: Open Sans comes from `toiletmap-design-system/fonts.css`
  (`@fontsource/open-sans`), built into `/_astro/` with the immutable `/_astro/*` caching. Its
  licence is copied to `/fonts/open-sans-LICENSE.txt` (`src/integrations/fontLicence.ts`).
- Every connection is same-origin: the API proxy, Plausible's `/api/event` and the CMS
  status check. Auth0 sign-in and dataset downloads are navigations, which CSP does not
  govern.

### The CMS policy

`/cms` has its own policy for Sveltia CMS, built from what the pinned Sveltia build fetches.
It allows:

- the pinned package on unpkg (`SVELTIA_CMS_VERSION`, checked against
  `public/cms/cms-loader.js` by `src/cms.test.ts`);
- the few modules Sveltia imports at run time (`SVELTIA_MODULE_SOURCES`);
- Fontsource fonts on jsDelivr, the GitHub API, and `blob:` workers and frames.

Details and upgrades: [cms.md](cms.md).

### Reports and enforcement

<a id="report-only"></a>

The site policy is enforced (`Content-Security-Policy`, `SITE_CSP_ENFORCED`). The CMS policy
still ships as `Content-Security-Policy-Report-Only` (`CMS_CSP_ENFORCED`). The enforced
production policy also gets `upgrade-insecure-requests`, so serve a local production build over
HTTPS (`wrangler dev --local-protocol https`): WebKit upgrades `http://localhost` too.

Browsers report violations of both policies to `/api/csp-report`, and each becomes one
`[csp] ...` line in the worker logs, with no query strings. Bodies over `MAX_CSP_REPORT_BYTES`
are dropped, and a per-isolate budget (`createCspLogBudget`) skips duplicates and caps the lines
per minute.

`e2e/csp.spec.ts` loads the main pages in Chromium against `astro dev` and fails on any
violation (report-only violations fire the same event). Not yet checked: Firefox, Sveltia
signed in, and scripts the Cloudflare zone may inject on the real domain.

**After the DNS cutover**: watch the `[csp]` lines in Workers Logs (toiletmap-client). With
the policy enforced, each one is something a visitor's browser blocked. Cloudflare zone
features that inject scripts would be blocked: Rocket Loader, Email Address Obfuscation, the
JavaScript challenge and Bot Fight Mode, and Web Analytics auto-injection. Keep them off for the
zone, or add what they need to the policy. To roll back, set `SITE_CSP_ENFORCED` to `false` and
deploy: the worker and the build's `_headers` both go back to report-only.

**Enforcing the CMS policy**: after a clean signed-in CMS session, set `CMS_CSP_ENFORCED`, run
the client tests and `csp.spec.ts`, and deploy.

## API proxy

`src/pages/api/[...path].ts`, with the logic in `proxyApiRequest` (`src/server/proxy.ts`). The
browser never calls toiletmap-server directly.

- **Allowed paths**: `/api/loos` and below (`ALLOWED_API_PREFIXES`), `POST /api/feedback`
  (`PUBLIC_POST_PATHS`) and `GET /api/geocode` (`PUBLIC_GET_PATHS`; other methods get 405).
  Anything else is a 404. Paths with dot segments, encoded slashes or backslashes, or `//` are
  refused. A new browser endpoint needs its prefix added here.
- **Upstream**: the `API` service binding in production, else `PUBLIC_API_URL`. On a preview
  host `<branch>-toiletmap-client...` the proxy calls the matching `<branch>-toiletmap-server`.
- **Writes**: any method other than GET, HEAD and OPTIONS must send an `Origin` equal to the
  site (else 403). The proxy then attaches `Authorization: Bearer <access_token>` from the
  httpOnly cookie. The token never reaches the page.
- **Server-side reads with the token**: a page that says whether changes go live asks
  `GET /api/loos/write-access` straight upstream, not through the proxy, with the cookie's
  token as a bearer token (`src/server/writeAccess.ts`). Only `direct`, the queue-mode flag,
  `largeMovesDirect` and `signInRequired` reach the page. A signed-out visitor's page asks
  nothing: `signInRequired` is true, and the add, edit and report pages show the sign-in
  prompt. `/contributions` asks `GET /api/contributions` the same way
  (`src/server/contributions.ts`, `fetchApiAsVisitor`); the page is `no-store`.
- **Exception, feedback**: `POST /api/feedback` may come with no `Origin` (the Flutter app
  sends none) and never gets the token.
- **Place search** (`SITE_ONLY_PATHS`) is forwarded only for requests the browser marks as
  from this site's pages (`isFromOwnPage`), else 403 without calling upstream. The proxy adds
  the worker's `SITE_PROXY_SECRET`, which the server requires when it has it
  ([deployment](../../../docs/deployment.md#where-secrets-live)).
- **Bodies** are capped at `PROXY_MAX_BODY_BYTES` while they are read; bigger ones get a 413
  without calling upstream. `/contact`'s form post without JavaScript has the same cap.
- **Headers**: the browser's `Cookie` is never forwarded. `cf-connecting-ip` and
  `x-forwarded-for` are both set to the visitor's `cf-connecting-ip`. From the response,
  `set-cookie`, `access-control-*` and the upstream CSP are removed. Every proxy response has
  `content-security-policy: default-src 'none'; frame-ancestors 'none'` and `nosniff`.
- **Exception, legacy GraphQL**: exactly `/api` and `/api/` go to the server's
  `/api/graphql` (`proxyLegacyGraphqlRequest`). No `Origin` check, no cookies, no token;
  upstream CORS headers pass through. Its own body cap is smaller, and its 405 and 413 errors
  carry `access-control-allow-origin: *`.

Server-rendered pages call the server directly with `fetchApi` (`src/server/proxy.ts`), not
through the proxy.

## Legacy URL redirects

All are 301s, done by routes (middleware would not run for paths `astro dev` hands to the
prerendered catch-all). The table is tested in `src/utils/legacyRedirects.test.ts`.

| Legacy URL | New URL | Route |
| --- | --- | --- |
| `/map/:lng/:lat[/:zoom]` (longitude first) | `/?lat=:lat&lng=:lng&zoom=:zoom` (default 16, clamped to 0–19) | `src/pages/map/[...path].ts` |
| `/map`, or unreadable coordinates | `/` | same |
| `/explorer/search?text=…&areaName=…` | `/explorer?q=…&area=…` (`sort=OLDEST_FIRST` becomes `sort=updated-oldest`; other legacy parameters dropped) | `src/pages/explorer/[...path].ts` |
| `/explorer/*` | `/explorer` | same |
| `/explorer/` | `/explorer`, query kept | `src/pages/explorer/index.astro` |
| `/explorer/loos/:id` | `/loos/:id` | same |
| `/login` | `/auth/login`, keeping a same-origin `returnTo` | `src/pages/login.ts` |
| `/api/auth/login`, `/logout`, `/callback` | `/auth/login`, `/auth/logout`, `/auth/callback` | `src/pages/api/auth/[...path].ts` |
| `/api/admin` | `/cms/` | `src/pages/api/admin.ts` |
| `/api/decap-oauth`, `/api/decap-oauth/callback` | `/api/cms-oauth/auth`, `/api/cms-oauth/callback`, query kept | `src/pages/api/decap-oauth/[...path].ts` |

`/login` and `/api/*` redirects are `no-store`; the others `public, max-age=3600`. Legacy URLs
that still exist natively (`/loos/:id`, `/posts/*`, `/about`, `/app/privacy`, `/dataset`,
`/explorer`, `/api/feedback`, the GraphQL `/api`) need no redirect. Internal legacy routes
such as `/api/auth/me` and legacy-only static files are 404s.

`/feedback`, where the message form was before it moved to `/contact`, is a 301 too, query
kept (`src/pages/feedback.ts`).

## Sign-in: returnTo and error pages

- **Every "Sign in" link returns to the current page.** The header builds it from the
  browser's URL and updates it as the map changes its URL. Other links use
  `loginHref(currentPath(...))`.
- `/auth/login` keeps `returnTo` in a short-lived httpOnly cookie next to `state` and `nonce`.
  `/auth/callback` checks it again before redirecting.
- `/auth/callback` writes the session cookies only after every step that can fail.
  `access_token` is httpOnly. The id_token is verified, then dropped. The only readable cookies
  are value-less flags
  (`src/utils/session.ts`): `signed_in=1`, and `admin_link=1` when the access token's
  `permissions` claim has `access:admin` (deleted otherwise), which only shows the menu's
  "Admin" link. Page scripts never see a name, email or sub. Deployed, every one of these
  cookies has the `__Host-` prefix ([cookie names](../../../docs/auth.md#server-middleware)).
  Pages that show "You suggested a change" notices get only `pendingAccountKey`
  (`src/server/pendingAccount.ts`), a truncated hash of a fixed prefix and the sub, to match
  those notices on this device.
  The session cookies all expire with the access token, with no refresh. When the flag has gone
  since the page loaded, the contribution forms send nothing and ask the visitor to sign in again (`sessionEndedSinceLoad` in
  `src/utils/siteNav.ts`) rather than have it refused with the server's `sign_in_required`.
  The draft is kept for when they come back.
- **`safeReturnTo`** (`src/utils/returnTo.ts`) accepts only a same-origin path. It refuses
  absolute and protocol-relative URLs, backslashes, control characters, other schemes, the
  same tricks percent-encoded up to three times, and the sign-in routes themselves (so
  sign-in cannot loop or sign straight out). Its tests list every case.
- **Error pages**: `/auth/callback` rewrites to `/auth/error`. The details travel in `locals`,
  so a crafted URL cannot put words on the page.

| Case | Status | Page |
| --- | --- | --- |
| Auth0 `access_denied` or `unauthorized` | 403 | "Sign-in didn't go through" |
| Auth0 `temporarily_unavailable` or `server_error` | 503 | "Sign-in isn't working right now" |
| `login_required` and similar; no state cookie; `invalid_grant` | 400 | "Your sign-in expired" |
| State or nonce mismatch | 400 | "We stopped this sign-in" |
| Missing code, other token failures | 400 | "We couldn't sign you in" |
| An exception in the callback; a token response without both tokens | 500 | "Something went wrong" |

Each page offers "Try signing in again" (keeping `returnTo`), "Back to the map" and "Send
feedback". Auth0's `error_description` is shown only when the state matched.

## Tests

`src/server/**/*.test.ts` and `src/utils/*.test.ts` for the files above,
`src/contentImages.test.ts`, `src/cms.test.ts`, `e2e/csp.spec.ts`, `e2e/redirects.spec.ts`,
`e2e/sign-in.spec.ts` and `e2e/proxy.spec.ts`.
