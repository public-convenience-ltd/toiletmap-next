# Toilet Map

The [Toilet Map](https://www.toiletmap.org.uk) is an open map of public toilets in the UK, run
by Public Convenience Ltd. This monorepo holds:

- the public website, a Cloudflare Worker (`apps/toiletmap-client`). It replaces the legacy
  site at www.toiletmap.org.uk when DNS is cut over;
- the API and admin, a second Cloudflare Worker (`apps/toiletmap-server`), backed by Postgres
  with PostGIS on Supabase;
- the Flutter mobile app (`apps/toiletmap-app`).

## Workspace

| Path | What |
| --- | --- |
| `apps/toiletmap-server` | API and `/admin` worker: Hono, Prisma, Supabase migrations, tests |
| `apps/toiletmap-client` | Public site worker: Astro and Preact, map, add/edit forms, sign-in, `/dataset`, `/cms` |
| `apps/toiletmap-design-system` | Shared Preact components and CSS tokens |
| `apps/toiletmap-app` | Flutter app |
| `packages/auth` | `@toiletmap/auth`: Auth0 RS256 token verification, used by both workers |
| `packages/opening-hours` | `@toiletmap/opening-hours`: opening-times validation, formatting and open-now |

## Run it locally

1. Install Docker. Run `nvm use` (Node version from `.nvmrc`) and `corepack enable` (the pnpm
   version is pinned in `package.json`).
2. `pnpm install`
3. `make db-start`: starts the local Supabase database with migrations and seed data.
4. `make dev-server`: the API and `/admin` on http://localhost:8787, and a mock Auth0 on
   http://127.0.0.1:44555.
5. In a second terminal:

   ```bash
   cp apps/toiletmap-client/.dev.vars.example apps/toiletmap-client/.dev.vars
   make dev-client
   ```

   The site is on http://localhost:4321. Without `.dev.vars` the client talks to the
   production API and Auth0.
6. Sign in on the mock Auth0 page ("Continue as Test User"). For tokens and real Auth0, see
   [docs/auth.md](docs/auth.md).

Notes:

- Both `dev` scripts start the mock Auth0. The second one logs a "port in use" error, which is
  harmless.
- The server needs no env file: `env.development` in `apps/toiletmap-server/wrangler.jsonc`
  holds every local value. If you create a server `.dev.vars`, Wrangler ignores `.env`.
- After pulling new migrations into a running database, run
  `pnpm exec supabase migration up --local` in `apps/toiletmap-server`.

## Tests

```bash
pnpm --filter toiletmap-server test:e2e        # needs make db-start
pnpm --filter toiletmap-server typecheck
pnpm --filter toiletmap-server typecheck:test
pnpm --filter toiletmap-client test
pnpm --filter toiletmap-client typecheck
pnpm --filter toiletmap-design-system test
pnpm ci:check                                  # Biome
```

More in [docs/testing.md](docs/testing.md).

## Documentation

| Topic | Where |
| --- | --- |
| How the system fits together | [docs/architecture.md](docs/architecture.md) |
| Who can write, queueing, caps, kill switch | [docs/write-safety.md](docs/write-safety.md) |
| Sign-in, tokens, admin access | [docs/auth.md](docs/auth.md) |
| Running tests | [docs/testing.md](docs/testing.md); Playwright: [apps/toiletmap-client/e2e/README.md](apps/toiletmap-client/e2e/README.md) |
| Deploying, secrets, previews, rollback | [docs/deployment.md](docs/deployment.md) |
| Rate limits | [rate-limiting.md](apps/toiletmap-server/docs/operations/rate-limiting.md) |
| Logs and health checks | [monitoring.md](apps/toiletmap-server/docs/operations/monitoring.md) |
| Daily dataset export | [dataset-export.md](apps/toiletmap-server/docs/operations/dataset-export.md) |
| REST API reference | `/api/docs` on a running server; [openapi.json](apps/toiletmap-server/docs/openapi.json) |
| API worker, input limits, legacy GraphQL | [apps/toiletmap-server/README.md](apps/toiletmap-server/README.md) |
| Website worker | [apps/toiletmap-client/README.md](apps/toiletmap-client/README.md) |
| Client headers, CSP, API proxy, redirects | [apps/toiletmap-client/docs/security.md](apps/toiletmap-client/docs/security.md) |
| CMS and site content | [apps/toiletmap-client/docs/cms.md](apps/toiletmap-client/docs/cms.md) |
| Analytics | [apps/toiletmap-client/docs/analytics.md](apps/toiletmap-client/docs/analytics.md) |
| Design system | [apps/toiletmap-design-system/README.md](apps/toiletmap-design-system/README.md) |
| Mobile app | [apps/toiletmap-app/README.md](apps/toiletmap-app/README.md) |
| Runbooks | [kill switch](docs/runbooks/kill-switch.md), [revert an account](docs/runbooks/revert-by-account.md), [erase a contributor](docs/runbooks/erase-contributor.md), [cutover checklist](docs/runbooks/cutover-checklist.md) |

## Contributing

Open a pull request; the template lists the checks. `pnpm check:fix` runs Biome with fixes,
and a pre-commit hook runs it on staged files. Merging to `main` deploys to production (see
[docs/deployment.md](docs/deployment.md)). AI agents: read [AGENTS.md](AGENTS.md).

## Licence

MIT. See [LICENCE](LICENCE).
