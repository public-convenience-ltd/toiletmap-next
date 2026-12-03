# Toilet Map Monorepo

Public Convenience Ltd. maintains the UK’s largest open database of publicly accessible toilets. The Toilet Map hosts more than 14,000 facilities and is designed to be accurate, sustainable, and freely available. Everyone needs a toilet sooner or later; our mission is to make sure people can find one quickly, especially those with accessibility needs.

This repository contains the code that powers both the public API and the admin tooling (the primary Cloudflare Worker) as well as a new frontend worker that will evolve into the public-facing experience. The project is 100% open source and supported by an amazing community of contributors and sponsors.

## Project Overview

- **What we ship**: REST API, geospatial queries, authentication, admin dashboard, public-facing client worker with add/edit toilet forms
- **Runtime**: Cloudflare Workers with Hono, Prisma, and Supabase/PostGIS
- **Edge Caching**: High-performance caching for toilet data and map tiles at the edge
- **Why a monorepo**: keeps the API/admin worker and the frontend worker aligned, sharing tooling, CI, and documentation

## Workspace Layout

| Workspace          | Path                    | Purpose                                                                                                                        |
| ------------------ | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `toiletmap-server` | `apps/toiletmap-server` | API + admin Cloudflare Worker. Routing, services, Prisma schema, Supabase migrations, docs, and tests. |
| `toiletmap-client` | `apps/toiletmap-client` | Public-facing frontend (Astro, Preact, SSR) including add/edit forms and Auth0 login. See [Architecture](apps/toiletmap-client/docs/architecture.md). |
| `toiletmap-app`    | `apps/toiletmap-app`    | Mobile application (Flutter). |
| `toiletmap-design-system` | `apps/toiletmap-design-system` | Shared Preact component library (Badge, Button, Icon, OpeningHoursInput, TriStateToggle, etc.). |
| `@toiletmap/auth`  | `packages/auth`         | Shared Auth0 JWT verification utilities used by both the server and client workers. |

Each workspace keeps its own `package.json` and configuration files, but all dependencies are managed through pnpm at the repository root.

## Prerequisites

- Node.js 20.19+ (match `.nvmrc` using fnm, asdf, nvm, etc.)
- pnpm 8+ (we recommend 10.x)
- Wrangler CLI authenticated against the Cloudflare account you deploy to
- Docker + Supabase CLI if you plan to run the local Postgres/PostGIS stack
- Auth0 credentials (see the server workspace README for the exact environment variables)
- Flutter SDK & Android SDK (for mobile app development)

Optional:

- Vercel CLI or other tooling for experimental deployments

## Getting Started

Clone the repository, switch to the required Node version, and install dependencies:

```bash
fnm use                       # or nvm/asdf equivalent, matching .nvmrc
pnpm install                  # installs all workspace dependencies
```

Create your local environment files (examples are inside `apps/toiletmap-server`):

```bash
cp apps/toiletmap-server/.env.example apps/toiletmap-server/.env
cp apps/toiletmap-server/.dev.vars.example apps/toiletmap-server/.dev.vars
```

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

We love contributions! See `ONBOARDING.md` for deeper architectural context and `apps/toiletmap-server/docs/onboarding/overview.md` (inside the server workspace) for coding standards, testing expectations, and deployment guidance. Please also review the Code of Conduct before interacting with the community.

Have questions about the dataset or want API access without hacking on the repo? Check out Toilet Map Explorer or reach out to the maintainers. Happy mapping!
