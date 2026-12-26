# Testing

## Server

From `apps/toiletmap-server` (projects in `vitest.config.ts`):

```bash
pnpm test:unit                                     # test/unit; no database or Docker
pnpm test:integration                              # test/integration and test/admin; needs the database
pnpm test:integration test/integration/loos.read.spec.ts
pnpm test                                          # both: unit first, then integration
```

Each runs `scripts/test.sh`: `prisma generate`, then `vitest run` with the arguments passed
through (a bare `--` is dropped, so `pnpm test:unit -- <file>` also runs one file). Unit
files run in parallel. Integration files run one at a time, because they share the database,
and use `test/integration/setup.ts` as their setup file. From the repository root, `pnpm test` runs the unit tests of every package and
`pnpm test:integration` the server's integration project.

Tests never start the database: `pnpm bootstrap` does, or
`pnpm --filter toiletmap-server supabase:start`. `setup.ts` fails fast with a message when:

- the database is unreachable: start it as above;
- migrations are missing: run `pnpm exec supabase migration up --local` in
  `apps/toiletmap-server` (non-destructive), or `pnpm supabase:reset` to rebuild.

The suite connects as `postgres` to `DEFAULT_TEST_DATABASE_URL`. Set
`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_TEST_HYPERDRIVE` to use another database
(`test/integration/utils/env.ts`).

### Writing a test

Specs are flat files: `test/integration/<area>.spec.ts`. A test that needs no database goes in
`test/unit/`, even when it calls the whole worker (`callApi` works there). Add a test to the
nearest existing spec rather than a new file of one or two: each integration file pays the
worker import and `setup.ts` again. Helpers in `test/integration/utils/`:

| Helper | Use |
| --- | --- |
| `callApi(path, init)` (`test-client.ts`) | Calls the worker's `fetch` directly, with `buildTestEnv()` |
| `readJson<T>(response)`, `jsonRequest(...)` | Response and request helpers |
| `readContract<T>(response, schema)` | `readJson`, and fails unless the body is exactly an `@toiletmap/api-contract` schema (no unknown or missing field) |
| `buildTestEnv(overrides)` (`env.ts`) | Worker env: test database, mock Auth0, allow-all rate limiters, no KV |
| `getTestContext().issueToken(claims)` (`setup.ts`) | A signed token. Default tokens have no permissions; pass `permissions: ["access:admin"]` for an admin. |
| `bearer(claims)` (`session.ts`) | An `Authorization: Bearer` header with such a token; `queuedBearer()` one whose writes are queued, `sessionHeaders(...)` a cookie session, `adminSessionHeaders()` an admin's |
| `createFixtureFactory()`, `uniqueLocation()` (`fixtures.ts`) | Seeds toilets, areas, `pending_change` and feedback rows, each tracked for cleanup; a random point away from other tests' toilets |
| `cleanupManager` (`cleanup.ts`) | Deletes tracked rows (toilets, areas, queued changes, feedback) after the file |
| `getPrismaClient()` (`setup.ts`) | Seed or inspect rows directly, such as `pending_change` |
| `looWrites`, `expectDirect`, `expectQueued`, `expectRefused` (`loo-writes.ts`) | A create, edit, report and restore, each against a fresh toilet, and checks of what became of it |
| `queuePage()`, `cardFor`, `approve`, `reject` (`review-queue.ts`) | The moderation queue as an admin reads and decides it |
| `settingsWithWriteMode(mode)` (`kv-fake.ts`) | A fake `SETTINGS` KV for kill-switch tests |
| `useAuth0ManagementStub()` (`auth0-management.ts`) | Blocked, failing and revoked users |
| `r2-fake.ts` | In-memory R2 for the dataset export |

Both projects share `test/helpers/`, which never imports the worker: `captureLogs()`
(`logs.ts`) records console lines for log checks; `worker.ts` has the no-op and capturing
`ExecutionContext`s, an in-memory `caches.default` (`installEdgeCache()`), `appWith(path,
router, variables)` for a router with injected services, and `offlineEnv()` for `createApp`
with no database; `useOfflineSignIn()` (`offline-sign-in.ts`) signs such a request in, with
no network; `pendingChange()` (`pending-change.ts`) builds a queued change as the review queue
and approval get it.

Rules:

- An anonymous add, edit, report or restore returns 401 `sign_in_required`. To queue a
  `pending_change`, send it as `queuedBearer()` (202), and track its id with
  `cleanupManager.trackPendingChange(id)`.
- Never call real services. Mock `fetch` for geocoders, Slack and Auth0. Both projects'
  setup files install `test/network-guard.ts`: a real `fetch` to anything but the mock Auth0
  fails the test, even when the code under test catches the error.
- Rate limiters allow everything in tests. Limiter keys are unit-tested in
  `test/unit/rate-limit-keys.test.ts`.
- The daily cap is set very high in `buildTestEnv`. `loos.daily-cap.spec.ts` sets its own.
- No coverage tool is installed.

## Client, design system and packages

```bash
pnpm --filter toiletmap-client test           # Vitest: unit, component and SSR render
pnpm --filter toiletmap-client typecheck      # tsc and astro check
pnpm --filter toiletmap-design-system test
pnpm --filter toiletmap-design-system typecheck
pnpm --filter @toiletmap/auth test
pnpm --filter @toiletmap/opening-hours test
pnpm --filter @toiletmap/api-contract test
```

The client's SSR render tests (`src/render.test.ts` and `src/*.render.test.ts`) need a build
first: `pnpm --filter toiletmap-client build`. Without one, or with one that lacks a route or
page they test, they are skipped locally and fail when `CI` is set
(`apps/toiletmap-client/src/test/builtWorker.testutil.ts`).

Shared helpers: the client's JSON response, `fetch` stub and in-memory `localStorage` are in
`apps/toiletmap-client/src/test/stubs.testutil.ts`. CSS tests in every package read rules with
`apps/toiletmap-design-system/src/css.testutil.ts`, not by matching source text.

No real waits: run a debounce on fake timers advanced by its exported constant (such as
`NEARBY_DEBOUNCE_MS`), and to let a stubbed `fetch` settle use `nextTask()`
(`apps/toiletmap-client/src/test/timers.testutil.ts`) inside `act()`.

Browser tests (Playwright) run against the full local stack:
[apps/toiletmap-client/e2e/README.md](../apps/toiletmap-client/e2e/README.md).

## CI

`.github/workflows/ci.yml` runs on every pull request. Required checks: `Biome (Lint &
Format)`, `Type Check` and `Integration Tests` (the auth and API contract package tests and
the server unit tests while Supabase starts in the background, then the server's integration
tests). Opening hours, the design system and the client are tested in `Client Checks`. The
other jobs (client checks, Playwright, Flutter, Knip, workflow lint, Cloudflare build, docs) run too but
are not required. Production deploys wait for the required checks, `Client Checks` and
`Cloudflare Build Check` ([deployment](deployment.md#what-runs-on-merge-in-order)).
Knip (`pnpm knip`, rules in `knip.json`) fails on an unused file, dependency, export or
exported type, and on a duplicate export. Drop `export` from what only its own file uses; tag
an export kept on purpose `@public` in its doc comment, with the reason.
The [security scans](deployment.md#security-scans) (gitleaks, OSV) are not required either.

To reproduce a failed job locally:

| Job | Run |
| --- | --- |
| `Biome (Lint & Format)` | `pnpm ci:check` (`pnpm check:fix` fixes most) |
| `Type Check` | `pnpm typecheck` |
| `Integration Tests` | `pnpm --filter @toiletmap/auth test`, `pnpm --filter @toiletmap/api-contract test`, then `pnpm --filter toiletmap-server test` with the database running |
| `Client Checks` | In `apps/toiletmap-client`: `pnpm build`, `pnpm check:assets`, then `pnpm test` (the SSR render test needs the build) and `pnpm typecheck`; and `typecheck` and `test` in the design system and `packages/opening-hours` |
| `Cloudflare Build Check` | The two "Build & Dry-Run Deploy" steps in `ci.yml`, in each worker |
| `E2E (Playwright)` | `pnpm test:e2e`; the job uploads the report, traces and server logs |
| `Knip (unused code)`, `Docs (links and paths)` | `pnpm knip`, `pnpm docs:check` |
| `Workflow Lint` | [Checking the workflows](deployment.md#checking-the-workflows) |
| `Mobile App (Flutter)` | `pnpm --filter toiletmap-app lint`, then `test` and `build` |
