# Testing

## Server

The server suite needs the local database. Tests never start it:

```bash
make db-start                                      # local Supabase, with migrations and seed data
pnpm --filter toiletmap-server test:e2e            # everything
pnpm --filter toiletmap-server test:e2e test/integration/loos.read.spec.ts
```

`test:e2e` runs `scripts/test-e2e.sh`: `prisma generate`, then `vitest run` over
`test/unit`, `test/admin` and `test/integration` (`vitest.config.ts`). Files run one at a
time. `test/integration/setup.ts` is the setup file for every test, so unit tests need the
database too.

`setup.ts` fails fast with a message when:

- the database is unreachable: start it with `make db-start`;
- migrations are missing: run `pnpm exec supabase migration up --local` in
  `apps/toiletmap-server` (non-destructive), or `pnpm supabase:reset` to rebuild.

The suite connects as `postgres` to `DEFAULT_TEST_DATABASE_URL`. Set
`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_TEST_HYPERDRIVE` to use another database
(`test/integration/utils/env.ts`).

### Writing a test

Specs are flat files: `test/integration/<area>.spec.ts`. Helpers in `test/integration/utils/`:

| Helper | Use |
| --- | --- |
| `callApi(path, init)` (`test-client.ts`) | Calls the worker's `fetch` directly, with `buildTestEnv()` |
| `readJson<T>(response)`, `jsonRequest(...)` | Response and request helpers |
| `buildTestEnv(overrides)` (`env.ts`) | Worker env: test database, mock Auth0, allow-all rate limiters, no KV |
| `getTestContext().issueToken(claims)` (`setup.ts`) | A signed token. Default tokens have no permissions; pass `permissions: ["access:admin"]` for an admin. |
| `createFixtureFactory()` (`fixtures.ts`) | Creates toilets |
| `cleanupManager` (`cleanup.ts`) | Deletes tracked rows after the run |
| `getPrismaClient()` (`setup.ts`) | Seed or inspect rows directly, such as `pending_change` |
| `settingsWithWriteMode(mode)` (`kv-fake.ts`) | A fake `SETTINGS` KV for kill-switch tests |
| `useAuth0ManagementStub()` (`auth0-management.ts`) | Blocked, failing and revoked users |
| `r2-fake.ts` | In-memory R2 for the dataset export |

Rules:

- An anonymous `POST` or `PUT /api/loos` returns 202 and queues a `pending_change`. Track its
  id with `cleanupManager.trackPendingChange(id)`.
- Never call real services. Mock `fetch` for geocoders, Slack and Auth0.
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
```

The client's SSR render test (`src/render.test.ts`) needs a build first:
`pnpm --filter toiletmap-client build`.

Browser tests (Playwright) run against the full local stack:
[apps/toiletmap-client/e2e/README.md](../apps/toiletmap-client/e2e/README.md).

## CI

`.github/workflows/ci.yml` runs on every pull request. Required checks: `Biome (Lint &
Format)`, `Type Check` and `Integration Tests`. The other jobs (client checks, Playwright,
Flutter, Knip, workflow lint, Cloudflare build, docs) run too but are not required.
