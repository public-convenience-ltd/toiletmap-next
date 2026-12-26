# toiletmap-client

The public Toilet Map website: Astro with Preact islands, on a Cloudflare Worker. It serves
the map, toilet pages, the add, edit and report forms, sign-in, content pages and the blog,
`/dataset`, `/explorer` and `/cms`. All API calls go through its same-origin `/api/*` proxy to
toiletmap-server. How it fits with the rest: [docs/architecture.md](../../docs/architecture.md).

## Run it

Follow the [README](../../README.md#run-it-locally): `pnpm bootstrap`, then `pnpm dev` at the
root runs the server and the client together. This package's `pnpm dev` starts only the mock
Auth0 and `astro dev` on http://localhost:4321, with `env.development` of `wrangler.jsonc`
(the local server and the mock). Sign-in: [docs/auth.md](../../docs/auth.md#local-development).

## Scripts

| Script | What it does |
| --- | --- |
| `pnpm dev` | The mock Auth0 and `dev:astro` |
| `pnpm dev:astro` | `astro dev` with `CLOUDFLARE_ENV=development` (`astro.config.ts` defaults `astro dev` to it anyway) |
| `pnpm build` | `astro build` with the top-level config (no `API` binding) |
| `pnpm build:production`, `pnpm build:preview` | Builds for that Wrangler environment |
| `pnpm run deploy` | `build:production`, then `wrangler deploy --env production` |
| `pnpm check:assets [dist]` | Fails if the build references an `/_astro/` file it did not emit. CI and `deploy-production.yml` run its script; `pnpm run deploy` does not |
| `pnpm test` | Vitest: unit, component and SSR render (the render test needs a build) |
| `pnpm typecheck` | `tsc` and `astro check` (TypeScript 6; see [AGENTS.md](../../AGENTS.md)) |
| `pnpm test:e2e`, `pnpm test:e2e:ui` | Playwright (`:ui` opens its UI); see [e2e/README.md](e2e/README.md) |
| `pnpm cf-typegen` | Writes `worker-configuration.d.ts` (gitignored) from `wrangler.jsonc`, ignoring `.env` and `.dev.vars` so it matches CI. The type checks need it: `pnpm bootstrap` and the root `pnpm typecheck` run it; run it yourself after changing `wrangler.jsonc` |

## Folders

| Path | What |
| --- | --- |
| `src/pages/` | Routes: Astro pages and endpoints |
| `src/components/` | Preact islands and Astro components, one folder per feature |
| `src/layouts/` | `BaseLayout` (document and meta), `MapLayout`, `ContentLayout` |
| `src/api/` | Browser data layer: API calls, the IndexedDB map cache and saved toilet details |
| `src/server/` | Worker-only code: the `/api/*` proxy and the pages' own API reads (`loadLoo`, `loadWriteAccess`, `loadContributions`), CSP and security headers, CMS OAuth, dataset, sitemap, Plausible, `constantTimeEquals`. Never import it from an island (`boundary.test.ts` checks) |
| `src/lib/` | Small helpers safe in the browser and the worker (`guards.ts`) |
| `src/utils/` | Other page and worker helpers: sign-in, SEO, content, redirects |
| `src/hooks/` | Preact hooks |
| `src/integrations/` | Astro hooks: the static `_headers`, the font licence, and `env.development` for `astro dev` |
| `src/middleware.ts` | Security headers on worker-rendered responses |
| `src/content/`, `src/content.config.ts` | Markdown pages and posts, edited through `/cms` |
| `src/types/`, `src/test/` | Shared types; test setup and fakes |
| `public/` | Static files, including `public/cms/` and `public/images/uploads/` |
| `e2e/` | Playwright specs |

## Routes

| Route | What |
| --- | --- |
| `/`, `/loos/:id` | The map, with a toilet selected. Unknown ids are a 404; removed toilets are `noindex`. |
| `/loos/add`, `/loos/:id/edit`, `/loos/:id/remove` | Add, edit and report forms, for signed-in visitors. Contributing needs an account: a signed-out visitor gets the "Want to contribute toilet data?" sign-in prompt at the same URL instead (`src/components/SignInToContribute/`, `noindex`, status 200) |
| `/auth/login`, `/auth/callback`, `/auth/logout`, `/auth/error` | Sign-in ([docs/auth.md](../../docs/auth.md)) |
| `/contact` | Message to the team, with its email address under the form (`src/content/pages/contact.md`). Works without JavaScript. `/feedback` redirects to it. |
| `/admin` | 302, `no-store`, to the server's `/admin` (`getUpstreamApiUrl`, so a preview's own server). The menu's "Admin" link, shown to signed-in admins (the `admin_link` flag, `src/utils/session.ts`); the admin tool checks access itself. |
| `/contributions` | The signed-in visitor's own changes, waiting and on the map (`GET /api/contributions`). Private: `noindex`, never cached, not in the sitemap; signed out, it sends them to sign in. The header's "Contributions" link, the queued results of the form and the report flow, and the "awaiting review" notice link to it. |
| `/dataset`, `/dataset/latest/*`, `/dataset/archive/*` | Open data page and files from R2 ([dataset export](../toiletmap-server/docs/operations/dataset-export.md)) |
| `/dataset/reference` | Every field and the exact file format (`src/pages/dataset/reference.astro`, prerendered). The fields are in `src/utils/datasetFields.ts`, checked against the export's columns and fixtures |
| `/explorer` | The dataset in numbers: overview, a searchable toilet list (filters in the URL; works without JavaScript) and coverage by area. Data from `GET /api/loos/statistics` and `/api/loos/search`, cut to public fields in `src/api/explorer.ts`. Filtered views are disallowed in robots.txt. |
| `/about`, `/privacy`, `/app/privacy`, `/posts/*` | Prerendered content from `src/content/` |
| `/app` | The app page (`src/pages/app.astro`, prerendered). Title and intro from `src/content/pages/app.md`; store links in `src/utils/appStores.ts` |
| `/developers` | The API for third parties (`src/pages/developers.astro`, prerendered). Its address, operations and limits are in `src/utils/developerApi.ts`, checked against the server's `docs/openapi.json` |
| `/cms/`, `/api/cms-oauth/*` | Sveltia CMS and its GitHub sign-in ([docs/cms.md](docs/cms.md)) |
| `/api/*` | The API proxy ([docs/security.md](docs/security.md#api-proxy)) |
| `/api`, `/api/` | Legacy GraphQL, proxied to the server |
| `/js/p.js`, `/api/event` | Plausible, only when `PLAUSIBLE_DOMAIN` is set ([docs/analytics.md](docs/analytics.md)) |
| `/api/csp-report` | CSP violation reports |
| `/sitemap.xml`, `/sitemap-<n>.xml`, `/robots.txt`, `/posts/rss.xml` | SEO. The numbered parts split a sitemap too big for one file. What crawlers may not fetch, and why, is in `src/utils/robots.ts`. |
| `/dev/components` | Design-system kitchen sink, dev and preview only ([developer tools](#developer-tools)) |
| `/map/*`, `/explorer/*`, `/login`, `/api/auth/*`, `/api/admin`, `/api/decap-oauth/*` | Legacy URLs, 301-redirected ([docs/security.md](docs/security.md#legacy-url-redirects)) |

Unknown paths get the 404 page; unhandled errors the prerendered 500 page.

## Environment and bindings

Set per environment in `wrangler.jsonc`, local ones in `env.development`; `.dev.vars`
overrides them. The worker
reads them server-side through `cloudflare:workers`; islands get no env.

| Name | Kind | Notes |
| --- | --- | --- |
| `ENVIRONMENT` | var | `production`, `preview` or `development` (or `local`). `development`, `preview` and `local` mean `noindex`; anything else, unset included, counts as production. |
| `PUBLIC_API_URL` | var | The server, when there is no `API` binding. Dev: http://localhost:8787. Previews: set per branch with `--var`. |
| `AUTH0_ISSUER_BASE_URL`, `AUTH0_AUDIENCE`, `AUTH0_SCOPE` | var | |
| `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET` | secret | |
| `PLAUSIBLE_DOMAIN` | var | Optional; unset turns analytics off |
| `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET` | secret | Set in production. Unset: `/api/cms-oauth/auth` and `callback` answer 503, and `status` says `configured: false` |
| `SITE_PROXY_SECRET` | secret | Sent with place search; once the server has it, it refuses place search without it. Dev: a var in `env.development`. See [deployment](../../docs/deployment.md#where-secrets-live). |
| `SITE_URL`, `CLOUDFLARE_ENV` | build time | Canonical origin (default the live site); which Wrangler env to build |
| `API` | service binding | The server. Production only. |
| `EXPORTS` | R2 | Dataset files, read-only. Production only. |
| `CMS_OAUTH_RATE_LIMIT` | rate limit | Per-IP limit on CMS sign-in. Production and preview. |

## Test-version notice

On a branch preview (`ENVIRONMENT` is `preview`) a strip under the header says "Test version.
This is not the live Toilet Map." (`src/components/SiteChrome/EnvironmentNotice.astro`,
`isPreviewEnvironment`). Server-rendered pages add "Changes you make here will not affect the
live map." unless the preview uses production's API (`previewChangesStayOffLiveMap`).
Production and local development show no notice (`src/environmentNotice.render.test.ts`).

## Developer tools

In `astro dev` and on `development`, `preview` and `local` deployments the map has a
"Developer tools" button (a wrench, top right) that opens a panel. **Shift+D** opens and
closes it too, unless you are typing in a field. From 768px wide the panel sits beside the map
and the map stays usable, so you can pan and zoom with it open. On a phone it covers the map.
It shows:

- **Environment**: `ENVIRONMENT`, the build and commit, the server, whether you are signed in,
  and whether your edits would go live (the server's answer when the page loaded). Never
  tokens or personal data.
- **Data and cache**: toilets loaded, sync status and time, the `/updates` cursor, what is in
  IndexedDB. Refresh, Re-sync now, and Clear cache and reload (asks first).
- **Map**: zoom, centre, bounds, cluster radius and what is in view, updated as the map
  moves. Copy a link to the view or the coordinates.
- **Links**: `/dev/components`, the server's `/api/docs` and `/admin`.

One rule decides all of this, `src/utils/developerControls.ts`. In production (and with an
unknown `ENVIRONMENT`) there is no button, no shortcut, the panel's code is never fetched,
the page carries none of its CSS, and `/dev/*` is a 404 (`src/developerTools.render.test.ts`).
The CSS is added to the page by the panel's own chunk (`styles.ts`), because Astro would put a
CSS module into every map page. The code is in
`src/components/DeveloperTools/`.

## What the browser keeps

- **Map dataset**: the compressed list from `/api/loos/dump`, kept in IndexedDB and refreshed
  with `/api/loos/updates?since=<cursor>` (`src/api/mapCache.ts`). The server answers 400 to a
  cursor older than `SYNC_CURSOR_MAX_AGE_DAYS` (or one in the future) and the map starts again
  from the dump.
- **Toilet details**: in memory, revalidated with `If-None-Match` (`src/api/loos.ts`). Each
  toilet opened is also saved in IndexedDB, up to `SAVED_LOO_DETAILS_LIMIT`, so it opens offline
  (`src/api/savedLooDetails.ts`). Only the public `GET /api/loos/:id` response is saved.
  `clearMapCache` (the developer tools' Clear cache and reload) removes them with the dataset.
  Both are in idb-keyval's default store under `MAP_CACHE_KEY` and `SAVED_LOO_DETAILS_KEY`
  (`src/api/constants.ts`). Neither expires by age.
- **Map view**: localStorage `MAP_VIEW_STORAGE_KEY`, the last centre and zoom, kept until
  cleared (`src/components/LooMap/mapView.ts`).
- **"You suggested a change"**: localStorage `PENDING_KEY_PREFIX` plus the toilet id, removed
  when read after `PENDING_TTL_MS` (`src/api/reports.ts`) or once the toilet's `updatedAt` is
  later than the time it was sent (a change has been written since). Each records whose it is, as
  `pendingAccountKey` (`src/server/pendingAccount.ts`), and shows only to that account. One with
  no account shows to anyone signed out in that browser.
- **Form drafts**: sessionStorage `draftKey()` (`loo-draft:<id>`), gone with the tab, and
  dropped after `DRAFT_MAX_AGE_MS` (`src/components/LooForm/draft.ts`).

Server-side caching: [docs/architecture.md](../../docs/architecture.md#read-caching).

## Deploy

Production deploys from CI on merge to `main`
([docs/deployment.md](../../docs/deployment.md)). By hand, always `pnpm run deploy`.

The Astro Cloudflare adapter fixes the Wrangler environment **at build time**: `astro build`
flattens `wrangler.jsonc` for the env in `CLOUDFLARE_ENV` into `dist/server/wrangler.json`,
and a later `wrangler deploy` uses that file. A plain `pnpm build` has no `API` binding and
production vars, and prerendered pages take `ENVIRONMENT` from the build. The `--env` passed
to Wrangler must match the build. To check a production build without deploying:

```bash
pnpm build:production && pnpm exec wrangler deploy --env production --dry-run
```

The output should list `env.API`, `env.EXPORTS` and `env.CMS_OAUTH_RATE_LIMIT`.

## Troubleshooting

- **Sign-in goes to the real Auth0, or the map shows production data**: something overrides
  `env.development`: `CLOUDFLARE_ENV` set in your shell, or a `.dev.vars` file.
- **"Mock Auth0 already running" on start**: another `pnpm dev` already runs it, and this
  one uses it. Harmless. Something else on port 44555 stops the mock with a message saying so.
