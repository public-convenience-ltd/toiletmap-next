# AGENTS.md

Context for AI coding agents working in this repository. Humans should start at the
[README](README.md).

## Workspace

- `apps/toiletmap-server`: API and `/admin` Cloudflare Worker (Hono, Prisma, Postgres with
  PostGIS on Supabase).
- `apps/toiletmap-client`: public site Cloudflare Worker (Astro and Preact).
- `apps/toiletmap-design-system`: shared Preact components and CSS tokens.
- `apps/toiletmap-app`: Flutter app. It reads the legacy GraphQL API.
- `packages/auth`: Auth0 token verification and token-response schema, and small security
  helpers (constant-time compare, random tokens, the rate-limit IP key), for both workers.
- `packages/opening-hours`: opening-times rules for the server, client and design system.
- `packages/api-contract`: REST response schemas (Zod), shared limits and geohash encoding for
  both workers. Browser code imports only its types and the Zod-free
  `@toiletmap/api-contract/limits` and `@toiletmap/api-contract/geohash`.

Paths starting with `src/` or `test/` are under `apps/toiletmap-server/` unless noted.

## Docs

Start at the README's [Documentation](README.md#documentation) index. Most used:

- [docs/architecture.md](docs/architecture.md): pipeline, caching, data model.
- [docs/write-safety.md](docs/write-safety.md): who writes directly and what is queued.
- [docs/auth.md](docs/auth.md): tokens, sessions, admin access.
- [docs/testing.md](docs/testing.md): test helpers and rules.
- [docs/deployment.md](docs/deployment.md): CI, deploys, secrets.

## Commands

From the repository root. Set up once with `pnpm bootstrap`; run everything with `pnpm dev`.

```bash
pnpm ci:check                                  # Biome lint and format (CI's form of pnpm check)
pnpm typecheck                                 # every package, plus server typecheck:test
pnpm test                                      # unit tests everywhere; no database
pnpm test:integration                          # server integration and admin; needs local Supabase
pnpm --filter toiletmap-server test:integration test/integration/loos.read.spec.ts
```

The required CI checks are Biome, the server typechecks and `Integration Tests`, which runs the
server's `pnpm test` (unit, then integration). Other jobs are in `.github/workflows/ci.yml`.
`pnpm test:e2e` is the client's Playwright suite. `pnpm docs:check` checks Markdown links and
paths.

## Hard rules

- **Migrations** are Supabase SQL files in `apps/toiletmap-server/supabase/migrations/`,
  named `YYYYMMDDHHMMSS_description.sql`. Make them idempotent and additive, with rollback steps in a
  comment. Never run `prisma migrate`. Apply locally with
  `pnpm exec supabase migration up --local` in `apps/toiletmap-server`. Production applies
  them on merge to `main`.
- **Legacy GraphQL is frozen.** No new fields; new features go to REST. Its output is pinned
  by `test/fixtures/legacy-graphql/`. Do not edit those fixtures or their README.
- **REST compatibility**: change the API only as the server README's
  [Compatibility](apps/toiletmap-server/README.md#compatibility) section allows. Any change to
  a stable operation regenerates `test/fixtures/api-compat/stable-surface.json`
  (`pnpm --filter toiletmap-server api:baseline`); a removed or changed line there is a break,
  never regenerated just to make a test pass.
- **Dataset export columns are an allowlist** (`LooService.getAllForExport`). Never add
  private columns (`contributors`, `removal_reason`, pending-change data).
  `test/fixtures/dataset-export/` must stay byte-identical.
- **No personal data in logs or Slack**: no IPs, user agents, emails, subs, contributor names,
  query strings or geocode queries. The logger drops the keys in `PERSONAL_DATA_KEYS`
  (`src/utils/logger.ts`) as a backstop.
- **Writes** go through `decideWrite` and the write guards. Never add a path that bypasses
  them. See [docs/write-safety.md](docs/write-safety.md).
- **Prisma**: get the Prisma client and the `Prisma` namespace from `src/prisma.ts`. It picks
  the Workers or Node client. Code that needs a client of its own (the `services` middleware,
  `/api/areas`, cron steps) uses `prismaClientFor`, or `withPrisma` to disconnect afterwards,
  from `src/with-prisma.ts`. Type-only imports from `src/generated/prisma/client` are fine.
  Never import from `node_modules/.prisma/`.
- **Admin and account privacy**: never render a submitter's IP, Auth0 sub or `reviewed_by` in the
  admin (the review queue compares them to say "possibly the same sender", and shows only that).
  `/admin`, the Overview, shows aggregates only: never per-person data (names, emails, IPs, subs,
  removal reasons, pending payloads). `/contributions` and `GET /api/contributions` list only the
  verified caller's own changes: never a rejected change or a hint that one existed, and never a
  parameter that names an account.
- **Routes stay thin**: validate with `validate()` and Zod, call a service, return its result.
- **Geocoding follows Nominatim's usage policy**: `mode=suggest` never reaches Nominatim,
  results with `attribution` show it, the User-Agent stays fixed, and the server may refuse
  callers other than the site's worker (`SITE_PROXY_SECRET`). See the
  [server README](apps/toiletmap-server/README.md#geocoding).
- **Tests make no network calls.** Mock `fetch` for geocoders, Slack and Auth0.
- **Docs**: a change updates every doc it makes untrue or incomplete, in the same pull
  request, in the place that already covers it. Search the Markdown files for what you
  changed before you finish. Prefer naming the constant or config key. If you copy a number,
  name its source next to it.
- **Workflows**: pin every action to a full commit SHA with a version comment. Checked by
  `test/unit/deploy-workflows.test.ts`; Wrangler config by `test/unit/wrangler-config.test.ts`.

## Gotchas

- Opening times: `null` is unknown, `[]` closed; equal pairs and overnight ranges are valid
  ([data model](docs/architecture.md#data-model)).
- Before writing a server spec, read [Writing a test](docs/testing.md#writing-a-test): anonymous
  writes are refused, and a queued one needs `queuedBearer()` and tracking for cleanup.
- Before adding a field to a toilet, read
  [the list of places](apps/toiletmap-server/README.md#adding-a-field-to-a-toilet): the typecheck
  misses several.
- `pnpm deploy` is a pnpm built-in. Use `pnpm run deploy`.
- The client pins TypeScript 6 because `@astrojs/check` needs the TypeScript 6 language
  service (`astro check` does not support TypeScript 7). The rest of the repo uses
  TypeScript 7. `renovate.json` points here.
- Do not upgrade `astro` in the client: the pin is deliberate
  ([client security](apps/toiletmap-client/docs/security.md#csp-in-one-page)).
- `GET /api/loos/geohash/:geohash` looks unused, but the live legacy site's map calls it
  ([environments](docs/architecture.md#environments)).
- Admin pages run under a strict CSP: no inline `<script>`, `<style>`, `style=""` or `on…=""`.
  They have no toilet forms, and use Hono JSX copies of the design system's components
  ([server README](apps/toiletmap-server/README.md#admin)).
- Developer-only features on the site must go through
  `apps/toiletmap-client/src/utils/developerControls.ts`, so production never renders or loads
  them ([developer tools](apps/toiletmap-client/README.md#developer-tools)).
