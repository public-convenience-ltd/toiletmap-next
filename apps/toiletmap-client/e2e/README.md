# Client end-to-end tests (Playwright)

Browser tests for the client, run against the real local stack:

| Piece | Where | Started by |
| --- | --- | --- |
| Postgres + PostGIS (Supabase) | `127.0.0.1:54322` | **you** (Playwright never starts it) |
| Mock Auth0 (`apps/toiletmap-server/scripts/start-auth-server.ts`) | `http://127.0.0.1:44555` | Playwright (`pnpm --filter toiletmap-server auth:server`) |
| toiletmap-server (`wrangler dev`) | `http://localhost:8787` | Playwright (`build:client`, then `dev:server`, in `toiletmap-server`) |
| Client (`astro dev`) | `http://localhost:4321` | Playwright, with `e2e/wrangler.e2e.jsonc` |

## Run locally

Once:

```bash
pnpm install
pnpm --filter toiletmap-server prisma:generate
cd apps/toiletmap-client && pnpm exec playwright install chromium webkit
```

Start the database (Docker must be running): `pnpm bootstrap` from the repository root, or
`pnpm --filter toiletmap-server supabase:start` once set up. Then run `pnpm test:e2e` from the
root, or, from `apps/toiletmap-client`:

```bash
pnpm exec playwright test                          # all projects
pnpm exec playwright test --project=desktop-chromium
pnpm exec playwright test edit.spec.ts --headed
pnpm exec playwright show-report                   # after a run
```

Playwright starts the other pieces and stops them afterwards. Servers you already started are
reused, each on its own, with one caveat the global setup checks: the client must use
`e2e/wrangler.e2e.jsonc`. A plain `pnpm dev` reads `wrangler.jsonc` and your `.dev.vars`.
Stop it (`pnpm exec astro dev stop`), or start it the way the config does:

```bash
CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH=e2e/wrangler.e2e.jsonc ASTRO_DEV_BACKGROUND=1 \
  ASTRO_DEV_TOOLBAR=off pnpm exec astro dev --port 4321
```

- The server must start before the client: both want the workerd inspector port, and only
  the client falls back to another.
- `ASTRO_DEV_BACKGROUND=1` stops Astro from detaching `astro dev` when it detects an AI agent.
- `ASTRO_DEV_TOOLBAR=off` (read by `astro.config.ts`) hides the dev toolbar, which would cover
  the map's details panel on phones.

Overrides: `E2E_DATABASE_URL` (default
`postgresql://postgres:postgres@127.0.0.1:54322/postgres`), `E2E_CLIENT_URL`,
`E2E_SERVER_URL`, `E2E_AUTH_URL`.

**A second stack side by side** (for example from another checkout) needs its own ports and
database. `E2E_CLIENT_PORT`, `E2E_SERVER_PORT`, `E2E_AUTH_PORT` and `E2E_INSPECTOR_PORT`
(`e2e/support/ports.ts`; defaults 4321, 8787, 44555, 9229) move each piece, and Playwright
points the server and client at each other:

```bash
E2E_CLIENT_PORT=4401 E2E_SERVER_PORT=8801 E2E_AUTH_PORT=44601 E2E_INSPECTOR_PORT=9301 \
  E2E_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:<port>/<db> \
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_TEST_HYPERDRIVE=postgresql://toiletmap_web:toiletmap_web@127.0.0.1:<port>/<db> \
  pnpm exec playwright test
```

The mock Auth0 reads its port from `AUTH_SERVER_PORT`, and the server takes its ports and URLs
as `wrangler dev` flags. The client reads a gitignored copy of `e2e/wrangler.e2e.jsonc` with
the new URLs, `e2e/.wrangler.e2e.ports.jsonc`. Two runs in one checkout would still share
`test-results/`, `playwright-report/` and `e2e/.logs/`, so use one run per checkout.

## In CI

The `e2e` job in `.github/workflows/ci.yml` reserves the stack's fixed ports (Supabase
54320-54329 and 44555, so outgoing connections never take them), starts Supabase in the
background while it installs dependencies and browsers (cached), waits for it, and runs
`pnpm test:e2e` with `CI=true`. With `CI` set, Playwright never reuses servers, uses 2
workers and 1 retry, records traces on retry, and stops the whole run at
`globalTimeout`. The job uploads the report, traces and server logs even when the run fails.
A test that passed only on retry leaves the job green; the job lists it in its summary and as a
warning (from the JSON report, `test-results/results.json`).

## Logs and restarts

`e2e/support/log-web-server.ts` runs each server and writes its output, timestamped, to
`e2e/.logs/auth.log`, `server.log` and `client.log`. Wrangler's own debug logs go to
`e2e/.logs/wrangler/`. Nothing is written for reused servers.

A server that exits mid-run is restarted with backoff, up to `MAX_RESTARTS` (5) times, and the
restart is logged. Tests running during a restart can fail; in CI their retry normally passes.
The mock Auth0 runs on its own, apart from wrangler. It keeps its signing key between starts
(see [local development](../../../docs/auth.md#local-development)), so a restart keeps sessions.

## Projects

Defined in `playwright.config.ts`:

| Project | Device | Specs |
| --- | --- | --- |
| `desktop-chromium` | Desktop Chrome | all |
| `mobile-chromium` | Pixel 7 | `MOBILE_SPECS`, `screenshots.spec.ts` and `banners.spec.ts` |
| `mobile-webkit` | iPhone 13 | `MOBILE_SPECS` and one save journey in `freshness.spec.ts` |
| `mobile-landscape` | Pixel 7 landscape | `LANDSCAPE_SPECS` and `banners.spec.ts` |
| `mobile-landscape-webkit` | iPhone 13 landscape | `LANDSCAPE_SPECS` |

`MOBILE_SPECS` are the specs whose checks depend on the screen, touch or the browser's layout.
Specs about data and saving run on desktop only. A test meant for some projects only carries a
tag (`@desktop`, `@pixel`, `@iphone`, `@landscape`, `@not-landscape`, `@not-iphone`), which each
project filters with `grepInvert`, rather than calling `test.skip` in its body. Tests that set
their own viewport size are `@not-landscape`: on a landscape project they would repeat the
portrait project's run on the same device.

## How the tests work

**Signing in.** `authedTest` (`support/fixtures.ts`) signs in once per worker and reuses the
cookies. On Chromium it uses the real flow through the mock Auth0 page. WebKit refuses
`Secure` cookies on `http://localhost`, so the WebKit projects inject the same cookies without
`Secure`.

**Who writes directly.** The e2e server runs with `ENVIRONMENT=development` and no Auth0
Management API, so nobody counts as blocked: every signed-in write goes live. The mock "Test
User" (`access:admin`) backs `authedTest` and the `loos` fixture. `contributorTest` signs in as
`CONTRIBUTOR` (`support/api.ts`) through the mock's "Someone else" form, with no permissions. Plain `test` is signed out.
Blocked users are covered by the server's integration tests. See
[write safety](../../../docs/write-safety.md).

**Contributing without an account.** The server runs with its default `contributor_access`,
`account`: signed out, the add, edit and report pages are the "Want to contribute toilet
data?" prompt (`sign-in-to-contribute.spec.ts`), so tests that need a form sign in. A describe
that needs one value says `test.use({ contributorAccess: "anonymous" })` (the queued path:
`anonymous.spec.ts`, `draft.spec.ts`, and the anonymous describes of `report`, `restore` and
`feedback`) or `"account"` (`sign-in-to-contribute.spec.ts`, `verify.spec.ts`, the prompt
screenshots). Its tests then hold a lock shared by all workers (a file in the system temp
folder, per server port) while `support/contributorAccess.ts` writes the key to the local
server's KV store with `wrangler kv key put --local`, as the
[kill-switch runbook](../../../docs/runbooks/kill-switch.md#contributor-access) does, and waits
for the server and the site to answer with it (up to about 20 seconds after a change). Tests
that don't ask work under either value. The global setup and teardown delete the key, so a dev
server reused afterwards is back to the default.

**Forms.** Every save goes through the review sheet: `looForm(page).submit()` clicks both
buttons. `enterCoordinates` (`support/form.ts`) types into the location picker's "Enter
coordinates" box.

**Test data.** Tests never change seed rows; map tests only read the London seed rows.

- Tests that write create their own toilets through the `loos` fixture, named
  `[e2e <run id>] ...` and placed in the Midlands, away from the default view.
- The fixture deletes them after each test, with their `pending_change` and audit rows,
  through `apps/toiletmap-server/scripts/e2e-db.ts`.
- The global setup sweeps `[e2e ...]` rows left by aborted runs older than
  `E2E_SWEEP_MIN_AGE_MS` (an hour; `db-sweep.spec.ts`). Several runs may share the database,
  so recent rows are kept. To sweep by hand (`--all` also removes recent rows; only when no
  run is in progress):

  ```bash
  pnpm --filter toiletmap-server exec tsx scripts/e2e-db.ts sweep [--all]
  ```

**No network.** `blockRemoteHosts` (`support/network.ts`) answers every browser request to a
host outside the local stack, in every context: images (map tiles, blog photos) get a blank
PNG, pages an empty document, and anything else (Swagger UI's CDN) is refused. A context a
spec opens itself needs `blockRemoteHosts(context)` too. Place search is mocked per test with
`page.route` on `/api/geocode` (`map.spec.ts`, `panel.spec.ts`).

**Shared helpers.** `drag`, `markerAt` and `markerWithTipAt` are in `support/map.ts`,
`isOnTop` and `waitForStillLayout` (scrolling and layout have stopped) in `support/layout.ts`,
and `waitForIsland` (an island has hydrated) in `support/islands.ts`.

**No fixed waits.** Wait for the state the test needs: a locator assertion, `expect.poll`,
`waitForMapToSettle`, or `page.clock.fastForward` past a time the page measures itself. Two
pauses are left: `NO_FLING_PAUSE_MS` before a drag lets go (Leaflet's inertia is a span of
time), and `serverFetch`'s retry while the server restarts (`support/api.ts`).

**Map freshness.** `freshness.spec.ts` triggers a sync with a `visibilitychange` event
(`triggerMapSync`) instead of waiting for the poll, and reads the IndexedDB cache directly
(`readMapCache`). After a signed-in save, use `waitForSaved` (`support/form.ts`).
`offline.spec.ts` covers toilets opened with no connection and reads the saved details from
IndexedDB.

**Details panel.** The panel is a strip along the bottom of the map, as on the original site.
Expanded, its Close collapses it; collapsed, its Close closes it. `panel.spec.ts` covers
opening, expanding, collapsing, closing, focus and the marker staying clear on every project.
Every open is expanded: assert it with `expectDetailsExpanded` (`support/map.ts`).
`expandDetails` and `collapseDetails` click only when the panel is in the other state;
`closeDetails` clicks Close twice and `closeDetailsWithEscape` presses Escape twice. The spec
also checks that the map's buttons and attribution sit above the strip. On a phone on its side
(the `mobile-landscape` projects) the expanded panel covers most of the map, so the marker is
checked once it is collapsed.

**Banners.** `banners.spec.ts` drives the site into each kind of `Notice` and `Toast` (the
map's toasts and notices, the panel's, the forms', the kitchen sink's), checks their geometry
(a dismiss button tap-sized and centred on the first line, a map toast below the header, inside
the side insets and, from 768px, below the search bar and centred in the map; after "Yes", its
thanks a toast clear of the panel and the button where it was, showing a tick for a while) and
saves screenshots next to `screenshots.spec.ts`'s (`banners-*.png`).

**Headers, redirects and sign-in.** `csp.spec.ts` fails on any CSP violation on the main pages
([security](../docs/security.md#report-only)). `redirects.spec.ts` checks the legacy
redirects. `sign-in.spec.ts` checks the return to the page and the error pages.
