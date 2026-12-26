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
| `packages/auth` | `@toiletmap/auth`: Auth0 RS256 token verification and small security helpers, used by both workers |
| `packages/opening-hours` | `@toiletmap/opening-hours`: opening-times validation, formatting and summaries |
| `packages/api-contract` | `@toiletmap/api-contract`: REST response schemas (Zod) and shared limits, used by both workers |

The three packages export their TypeScript source (`exports` in each `package.json`), so they
have no build step.

## New here?

Read in this order. The first two are enough to start.

1. [Architecture](docs/architecture.md): "In one minute", the diagram and "Words used below".
2. [Run it locally](#run-it-locally), and click around the map and `/admin`.
3. The README of the part you will change: the [website](apps/toiletmap-client/README.md), the
   [API and admin](apps/toiletmap-server/README.md), the
   [design system](apps/toiletmap-design-system/README.md) or the
   [mobile app](apps/toiletmap-app/README.md).
4. [Write safety](docs/write-safety.md), if your change touches adding, editing or reviewing
   toilets.
5. Before you open a pull request: [Contributing](#contributing) and
   [Testing](docs/testing.md).

## Run it locally

1. Install Docker and start it: it must be running for steps 2 and 3. Run `nvm install`
   (installs and selects the Node version in `.nvmrc`) and `corepack enable` (the pnpm version
   is pinned in `package.json`).
2. `pnpm bootstrap`: installs dependencies, turns on the pre-commit hook, copies the server's
   `.env` from its example if missing, generates the Prisma clients, starts the local Supabase
   database and applies new migrations. Safe to re-run.
3. `pnpm dev`: the API and `/admin` on http://localhost:8787, the site on
   http://localhost:4321 and a mock Auth0 on http://127.0.0.1:44555, in one terminal.
4. Open the map. It starts in central London, where the local database has two toilets. The
   database is seeded with about fifteen real-looking toilets around the UK
   (`apps/toiletmap-server/supabase/seed.sql`), not the live data, so most of the map is empty.
5. Sign in at http://localhost:4321/auth/login. The mock Auth0 page has two buttons: "Continue
   as Test User (admin)" and "Sign in as Test Contributor (no permissions)". The admin can then
   open http://localhost:8787/admin. For tokens and real Auth0, see
   [docs/auth.md](docs/auth.md#local-development).

Notes:

- Both workers' local values are in `env.development` of their `wrangler.jsonc`; a `.dev.vars`
  only overrides them. `astro dev` picks `env.development` however it is started.
- After pulling new migrations, re-run `pnpm bootstrap`, or
  `pnpm exec supabase migration up --local` in `apps/toiletmap-server`.
- Stop or reset the database with `pnpm --filter toiletmap-server supabase:stop` or
  `supabase:reset` (reset wipes local data).

## Tests and checks

```bash
pnpm test                 # unit tests in every package; no database needed
pnpm test:integration     # server integration and admin tests; needs the database
pnpm test:e2e             # client Playwright; see apps/toiletmap-client/e2e/README.md
pnpm typecheck            # every package, plus the server's tests and scripts
pnpm check                # Biome lint and format (check:fix, lint, format to fix or narrow)
pnpm docs:check           # Markdown links, quoted paths and stale strings
pnpm check:all            # Biome, then the server's check (below)
```

`pnpm --filter toiletmap-server check` generates Prisma and the admin assets, then runs the
server's typechecks and a Wrangler dry-run deploy. More in [docs/testing.md](docs/testing.md).

## Documentation

| Topic | Where |
| --- | --- |
| How the system fits together | [docs/architecture.md](docs/architecture.md) |
| Rules for any change, migrations | [AGENTS.md](AGENTS.md#hard-rules); [migrations](docs/deployment.md#migrations) |
| Who can write, queueing, caps, kill switch | [docs/write-safety.md](docs/write-safety.md) |
| Sign-in, tokens, admin access | [docs/auth.md](docs/auth.md) |
| Running tests | [docs/testing.md](docs/testing.md); Playwright: [apps/toiletmap-client/e2e/README.md](apps/toiletmap-client/e2e/README.md) |
| Deploying, secrets, previews, rollback | [docs/deployment.md](docs/deployment.md) |
| Rate limits | [rate-limiting.md](apps/toiletmap-server/docs/operations/rate-limiting.md) |
| Logs and health checks | [monitoring.md](apps/toiletmap-server/docs/operations/monitoring.md) |
| Daily dataset export | [dataset-export.md](apps/toiletmap-server/docs/operations/dataset-export.md) |
| REST API reference | `/api/docs` on a running server; [openapi.json](apps/toiletmap-server/docs/openapi.json); for third parties, the site's `/developers` page and the [compatibility policy](apps/toiletmap-server/README.md#compatibility) |
| API worker, input limits, legacy GraphQL | [apps/toiletmap-server/README.md](apps/toiletmap-server/README.md) |
| Website worker | [apps/toiletmap-client/README.md](apps/toiletmap-client/README.md) |
| Client headers, CSP, API proxy, redirects | [apps/toiletmap-client/docs/security.md](apps/toiletmap-client/docs/security.md) |
| CMS and site content | [apps/toiletmap-client/docs/cms.md](apps/toiletmap-client/docs/cms.md) |
| Analytics | [apps/toiletmap-client/docs/analytics.md](apps/toiletmap-client/docs/analytics.md) |
| Design system | [apps/toiletmap-design-system/README.md](apps/toiletmap-design-system/README.md) |
| Mobile app | [apps/toiletmap-app/README.md](apps/toiletmap-app/README.md) |
| Reporting a vulnerability | [SECURITY.md](SECURITY.md) |
| Runbooks | [kill switch](docs/runbooks/kill-switch.md), [revert an account](docs/runbooks/revert-by-account.md), [erase a contributor](docs/runbooks/erase-contributor.md), [cutover checklist](docs/runbooks/cutover-checklist.md) |

## Contributing

Open a pull request; the template lists the checks. Every change follows the
[hard rules](AGENTS.md#hard-rules), whoever writes it. `pnpm check:fix` runs Biome with fixes,
and a pre-commit hook (`.husky/pre-commit`, turned on by `pnpm bootstrap`) runs it on staged
files. Merging to `main` deploys to production (see
[docs/deployment.md](docs/deployment.md)). AI agents: read [AGENTS.md](AGENTS.md).

## Licence

MIT. See [LICENCE](LICENCE).

The bundled Open Sans font files (`@fontsource/open-sans`) are under the SIL Open Font License
1.1; both builds ship its licence text beside them (`open-sans-LICENSE.txt`).
