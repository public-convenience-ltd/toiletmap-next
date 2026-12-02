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
| `packages/api-contract` | `@toiletmap/api-contract`: REST response schemas (Zod) and shared limits, used by both workers |

The three packages export their TypeScript source (`exports` in each `package.json`), so they
have no build step.

## Run it locally

1. Install Docker. Run `nvm use` (Node version from `.nvmrc`) and `corepack enable` (the pnpm
   version is pinned in `package.json`).
2. `pnpm bootstrap`: installs dependencies, turns on the pre-commit hook, copies the server's
   `.env` from its example if missing, generates the Prisma clients, starts the local Supabase
   database and applies new migrations. Safe to re-run.
3. `pnpm dev`: the API and `/admin` on http://localhost:8787, the site on
   http://localhost:4321 and a mock Auth0 on http://127.0.0.1:44555, in one terminal.
4. Sign in on the mock Auth0 page: "Continue as Test User" (an admin) or "Sign in as Test
   Contributor". For tokens and real Auth0, see [docs/auth.md](docs/auth.md#local-development).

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

To work with real data and run the API locally, start the Supabase development stack (loads 5,000 mock loos plus UK areas):

```bash
make db-start
```

Now launch the API/admin worker:

```bash
make dev-server
```

This command first generates the Prisma client and builds the admin interface assets, then concurrently runs the Vite build (watch mode), Wrangler dev server, and mock Auth0 server so you can visit your local Toilet Map immediately (default: `http://localhost:8787`).

To run the client worker (map, add/edit forms, Auth0 login):

```bash
make dev-client
```

## Code Quality

This project uses [Biome](https://biomejs.dev/) for linting and formatting. Biome is a fast, all-in-one toolchain that replaces ESLint and Prettier.

### Quick Commands

```bash
# Check code style (lint + format)
pnpm check

# Auto-fix issues
pnpm check:fix

# Only lint
pnpm lint

# Only format
pnpm format
```

Or use the Makefile shortcuts:

```bash
make check-style    # check lint + format
make fix-style      # auto-fix lint + format
make lint           # check linting only
make format         # check formatting only
```

### Editor Setup

**VSCode**: Install the [Biome extension](https://marketplace.visualstudio.com/items?itemName=biomejs.biome)

The workspace is already configured in `.vscode/settings.json` to:
- Use Biome as the default formatter
- Format on save
- Organize imports automatically
- Apply quick fixes on save

**Other editors**: See [Biome editor integrations](https://biomejs.dev/guides/integrate-in-editor/)

### CI Integration

All pull requests automatically run Biome checks via GitHub Actions. Make sure to run `pnpm check:fix` before pushing to avoid CI failures.

### Pre-commit Hooks

This project uses [Husky](https://typicode.github.io/husky/) to automatically run Biome checks on staged files before each commit.

**What runs on pre-commit:**
- Biome check with auto-fix (linting + formatting)
- Only runs on files you're committing (not the entire codebase)
- Automatically fixes what it can, blocks commit if unfixable errors exist

**First-time setup:**
The hooks are installed automatically when you run `pnpm install` (via the `prepare` script).

**Skipping hooks (use sparingly):**
If you need to bypass the pre-commit hook:
```bash
git commit --no-verify -m "your message"
# or
HUSKY=0 git commit -m "your message"
```

**Troubleshooting:**
If hooks aren't working:
1. Run `pnpm install` to reinstall hooks
2. Check that `.husky/pre-commit` exists and is executable
3. Ensure you're using Node 24 (`fnm use`)

## Common Tasks

### Building

```bash
make build-server      # client assets + worker bundle
make build-client      # frontend worker bundle
make build-app         # mobile app (flutter build apk)

```

### Testing & Verification

```bash
pnpm --filter toiletmap-client test               # client unit/component/SSR render tests (Vitest)
pnpm --filter toiletmap-client typecheck          # tsc + astro check
pnpm --filter toiletmap-client test:e2e           # Playwright browser tests
pnpm --filter toiletmap-design-system test        # design-system tests
pnpm --filter toiletmap-design-system typecheck
pnpm --filter toiletmap-server typecheck          # server source
pnpm --filter toiletmap-server typecheck:test     # server tests + scripts
pnpm --filter toiletmap-server test:e2e           # server unit/admin/integration tests (or: make test-server-e2e)
make check                                        # style check + typecheck + wrangler dry-run
```

- Server `test:e2e` and Playwright need Docker and the local Supabase stack running (`make db-start`). After pulling new migrations into a reused stack, run `npx -y supabase@2.122.1 migration up --local` in `apps/toiletmap-server`.
- Playwright setup and options: [apps/toiletmap-client/e2e/README.md](apps/toiletmap-client/e2e/README.md). Test and CI details (including required CI jobs): the "Testing & CI" section of [AGENTS.md](AGENTS.md).

### Development Helpers

```bash
make cf-typegen                              # generate cloudflare types
make token-issue                             # issue a test token
```

### Deployment

Production deploys automatically when a pull request is merged to `main`
([.github/workflows/deploy-production.yml](.github/workflows/deploy-production.yml)): production
migrations first, then the server, then the client, then a smoke check. Workers whose code didn't
change are skipped. See [docs/deployment.md](docs/deployment.md) for the order, where secrets live,
rolling back and switching to manual deploys, and [docs/runbooks/](docs/runbooks/README.md) for
incidents, the cutover, credential rotation and restores. By hand:

```bash
make deploy-server                           # deploys server
make deploy-client                           # deploys client
```

#### Database Migrations

Database migrations are automatically deployed via GitHub Actions:

- **Staging**: Push to `postgres-staging` branch → triggers deployment to staging Supabase
- **Production**: Push to `main` branch → the `migrate` job of the production deploy, before either worker deploys

Both can also be triggered by hand from GitHub Actions. See [ONBOARDING.md](ONBOARDING.md#migrations) for detailed migration creation and deployment instructions.

## Repository Structure (Top Level)

```
apps/
  toiletmap-server/        # API + admin worker
  toiletmap-client/        # public-facing frontend worker
  toiletmap-design-system/ # shared Preact component library
packages/
  auth/                    # shared @toiletmap/auth JWT utilities
docs/                      # project-wide docs (architecture, onboarding, ops)
package.json               # workspace scripts + overrides
pnpm-workspace.yaml        # workspace definition and onlyBuiltDependencies rules
```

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
