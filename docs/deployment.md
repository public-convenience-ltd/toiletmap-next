# Production deployment

Production deploys automatically on every push to `main` (a merged pull request), once CI has
passed on that commit, through
[`.github/workflows/deploy-production.yml`](../.github/workflows/deploy-production.yml)
("Deploy Production"). It can also be run by hand: Actions, Deploy Production, Run workflow.

## What runs on merge, in order

```
changes ───────────────────┐
wait-for-ci ─> migrate ────┴─> deploy-server ─> deploy-client ─> smoke
```

`changes` runs alongside `wait-for-ci` and `migrate`. `smoke` runs after either worker deploys,
so also after a client-only deploy, and after a failed client deploy.

| Job | What it does | When it runs |
| --- | --- | --- |
| `wait-for-ci` | Polls the check runs of the same commit (`gh api`) until the CI Checks jobs in its `CHECKS` list have finished: the required checks, `Client Checks` and `Cloudflare Build Check`. Fails if any finished other than successfully, or if they have not all finished within `WAIT_SECONDS`. | Always. |
| `changes` | Compares the pushed commit with the commit of the last **successful** run of this workflow on `main` to decide which workers changed. | Always. |
| `migrate` | `supabase db push` against the production Supabase project. A no-op when nothing is pending. | After `wait-for-ci` passed, only from `main`. The **only** place production migrations run. |
| `deploy-server` | `pnpm prisma:generate`, `pnpm build:client` (admin assets), the "Check required worker secrets" step (fails unless `AUTH0_MANAGEMENT_CLIENT_ID` and `AUTH0_MANAGEMENT_CLIENT_SECRET` are set on the worker), then `pnpm run deploy` in `apps/toiletmap-server`. | After `migrate`, when server code changed. |
| `deploy-client` | `pnpm build:production`, the built-asset check, then `wrangler deploy --env production` in `apps/toiletmap-client`. | After `migrate`, and after the server deploy succeeded or was skipped, when client code changed. |
| `smoke` | `curl`s the client home page, the server's `/health/ready`, the map's data (`/api/loos/dump`, which must hold at least 5,000 toilets), the proximity API through the client and the Flutter app's legacy GraphQL URL through the client. Retries each for up to about 3 minutes. Fails unless each returns 200 with the expected body shape and no GraphQL `errors`, and fails when the client deploy failed (production then still runs the previous client). Uses no secrets and no environment. | After either worker deployed, or the client deploy failed. |

**What counts as a change.** Server: anything under `apps/toiletmap-server/`, and the
client's `public/sprites/solid.svg` and `src/assets/logo.svg` (the admin build copies them).
Client: anything under `apps/toiletmap-client/`, including Markdown content under its `src/`
and `public/`. `packages/`, `apps/toiletmap-design-system/`, the root `package.json`,
`pnpm-lock.yaml`, `pnpm-workspace.yaml` and the workflow itself deploy both. Anything else
deploys nothing (the migrate job still runs), including, inside the trees above, `docs/`,
`apps/*/docs/`, other Markdown, `apps/toiletmap-server/test/`, `apps/toiletmap-client/e2e/`
and `*.test.ts(x)`. A manual run, a re-run, or a push that cannot be compared deploys both
workers.

`migrate`, `deploy-server` and `deploy-client` also require `refs/heads/main`, so "Run
workflow" from another branch deploys nothing. The `production` environment's main-only
branch rule is the hard control.

Comparing with the last successful run, not the previous push, means a failed or cancelled
run's changes are picked up by the next run, even a docs-only one.

**Why this order.** Migrations are additive, so the database is migrated before the code that
needs it, and the old code keeps working meanwhile. The server goes before the client because
the client calls it. Nothing deploys if the migration fails, and the client waits for a good
server deploy.

Runs are serialised (`concurrency: production`, never cancelled part-way). GitHub keeps at most
one run waiting; a newer merge replaces the waiting run. Nothing is lost, because the next run
compares with the last successful deploy. A run holds the slot while `wait-for-ci` waits, so
a merge that lands meanwhile waits for it, then for its own CI.

**A failed CI deploys nothing.** When a check in `CHECKS` fails on the pushed commit,
`wait-for-ci` fails and `migrate` and both deploys are skipped; the next push that passes
deploys its changes too. After a flaky failure, re-run the failed CI job, then re-run Deploy
Production (a re-run deploys both workers). A manual run waits for CI on the commit it
deploys as well. To deploy without CI, deploy by hand (below).

### Deploying by hand

```bash
pnpm --filter toiletmap-server run deploy
pnpm --filter toiletmap-client run deploy   # build:production, then deploy
```

`run` is required, because pnpm has a built-in `deploy` command. The server deploy assumes
`pnpm prisma:generate` and `pnpm build:client` have run in `apps/toiletmap-server`, and it
skips the secrets check. Neither runs migrations: run the workflow first, or from
`apps/toiletmap-server` run `supabase db push --db-url` with the production connection string,
as the `migrate` job does. Always deploy the client with `pnpm run deploy`: a plain `pnpm build` has no `API`
binding (see the [client README](../apps/toiletmap-client/README.md#deploy)). It skips the
built-asset check (`pnpm check:assets`) that CI and the workflow run after the build.

### Migrations

Write migrations as described in [AGENTS.md](../AGENTS.md#hard-rules). Production applies them
in the `migrate` job above. Staging: `supabase-migrations-stage.yml` pushes them to the staging
project on every push to `postgres-staging`, or by hand from any branch.

To add one, in `apps/toiletmap-server`:

1. Add `YYYYMMDDHHMMSS_description.sql` to `supabase/migrations/`, with a `-- Rollback:`
   comment (`test/unit/migration-rules.test.ts` checks both).
2. Grant `toiletmap_web` what the workers need. `test/integration/db-grants.spec.ts` pins its
   table privileges; extend it for a new table or privilege.
3. Edit `prisma/schema.prisma` by hand to match: no script pulls it from the database. A
   private column can stay unmapped, as `updated_by_sub` does.
4. Until the cutover the legacy site writes to the same tables, as `toiletmap_web`, so a new
   column must be nullable or have a default, and no new constraint or trigger may reject its
   writes.
5. Apply it locally with `pnpm exec supabase migration up --local`, and run the integration
   tests.

## After a deploy

The `smoke` job covers the basics. To check more by hand:

- `GET /health/ready` answers 200 and `GET /health/live` 200.
- Responses carry `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, HSTS without
  `preload` and a strict CSP (only `/api/docs` allows inline script).
- The server's `ALLOWED_ORIGINS` lists exact origins only; wildcards are ignored.
- Never test a write against production: it lands in the moderation queue or on the map.

## Where secrets live

GitHub (Settings, Secrets and variables, Actions):

| Secret | Used by |
| --- | --- |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Deploys, the secrets check, previews and their teardown |
| `SUPABASE_PRODUCTION_DB_PASSWORD` | The production `migrate` job |
| `SUPABASE_STAGE_DB_PASSWORD` | Staging migrations |
| `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET` | Preview workers (set with `wrangler secret put`) |
| `PREVIEW_AUTH0_MANAGEMENT_CLIENT_ID`, `PREVIEW_AUTH0_MANAGEMENT_CLIENT_SECRET` | Server previews only, as their `AUTH0_MANAGEMENT_*` secrets ([previews](#previews)) |

They are repository secrets. The production jobs declare `environment: production`, so the
production ones can move into that environment without editing the workflow (previews still
need the Cloudflare ones at repository level).

Worker secrets live on the workers in Cloudflare (`wrangler secret put`); deploys do not touch
them. Server: `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`, `AUTH0_MANAGEMENT_CLIENT_ID`,
`AUTH0_MANAGEMENT_CLIENT_SECRET`, and optional `MODERATION_SLACK_WEBHOOK` and
`TURNSTILE_SECRET_KEY`. Do not set `TURNSTILE_SECRET_KEY` yet: it makes `POST /api/feedback`
require a Turnstile token. The Flutter app cannot send one, and the website's feedback form
has no widget yet. Client: `AUTH0_CLIENT_ID`, `AUTH0_CLIENT_SECRET`, `GITHUB_OAUTH_CLIENT_ID`
and `GITHUB_OAUTH_CLIENT_SECRET` (set in production; they turn on CMS sign-in,
[cms.md](../apps/toiletmap-client/docs/cms.md)). Plain vars live in each
`wrangler.jsonc`; a deploy replaces any var set in the dashboard, so change vars in the file.

`SITE_PROXY_SECRET` (optional, on **both** workers, the same value) limits place search
(`GET /api/geocode`) to the site's own worker. Unset, the server answers anyone and logs a
warning once per isolate; deploys do not check for it. To turn it on, set it on the client first
(the server ignores the header until it has the secret), then on the server:

```bash
SECRET=$(openssl rand -hex 32)
(cd apps/toiletmap-client && printf '%s' "$SECRET" | pnpm exec wrangler secret put SITE_PROXY_SECRET --env production)
(cd apps/toiletmap-server && printf '%s' "$SECRET" | pnpm exec wrangler secret put SITE_PROXY_SECRET --env production)
unset SECRET
```

Then search for a place on the site: it should still find it. To rotate, delete the server's
copy first (`pnpm exec wrangler secret delete SITE_PROXY_SECRET --env production` in
`apps/toiletmap-server`), then run the commands above. Search keeps working throughout; from
the delete to the last command the server answers anyone, as it does when unset. Changing the
two values without the delete, in either order, refuses the site's searches (403) between the
two commands instead. Previews get their own per-branch value
([previews](#previews)); local development uses `local-dev-only` from `env.development`.

The Management app behind `AUTH0_MANAGEMENT_CLIENT_ID` needs only the `read:users` scope
([admin access](auth.md#admin-access)). To trim an older, wider grant: Auth0 dashboard →
Applications → APIs → **Auth0 Management API** → **Machine to Machine Applications** → that
app. Untick every permission except `read:users` (in particular `update:users`) and save. Then
check that `/admin` still works, that a signed-in edit goes live, and that Workers Logs show no
"Failed to check whether user is blocked" errors.

The production database password (role `toiletmap_web`) lives in the Hyperdrive config in
Cloudflare, not in a secret. Rotate it there
([database connection](architecture.md#database-connection)).

Both workers' production config binds the R2 bucket `toiletmap-exports`. Cloudflare rejects a
deploy whose bucket does not exist, so the owner creates it once
([dataset export](../apps/toiletmap-server/docs/operations/dataset-export.md#owner-setup-once)).

The write kill switch (`write_mode`) is not a var: it lives in the server's `SETTINGS` KV
namespace, so deploys never reset it ([kill-switch runbook](runbooks/kill-switch.md)).

Optional **repository** variables `PRODUCTION_CLIENT_URL` and `PRODUCTION_SERVER_URL`
override the smoke check's URLs (defaults: the two `workers.dev` hosts).

## Rolling back

**Code** (both workers keep their previous versions in Cloudflare):

```bash
# Client first (it depends on the server), then the server if needed.
cd apps/toiletmap-client
pnpm exec wrangler deployments list --name toiletmap-client
pnpm exec wrangler rollback --name toiletmap-client            # or: rollback <version-id>

cd ../toiletmap-server
pnpm exec wrangler deployments list --env production
pnpm exec wrangler rollback --env production                   # or: rollback <version-id>
```

Or use the worker's Deployments tab in the Cloudflare dashboard. A rollback lasts until that
worker is next deployed, so also revert the bad commit on `main`; the revert redeploys through
the normal pipeline.

**Database:** migrations are not rolled back automatically, and rolling back code does not
undo them. Fix forward with a new migration that reverses the change, merged to `main` like
any other. Additive migrations (new tables, columns, indexes) normally need no rollback for
the old code to keep working. For data loss, use Supabase's backups / point-in-time recovery
([restore runbook](runbooks/restore.md)).

Incidents, the domain cutover and its rollback, and credential rotation have their own
runbooks: see [runbooks/](runbooks/README.md).

## Switching to manual deploys

Delete the `push:` trigger from `deploy-production.yml`, leaving `workflow_dispatch`, and
change the trigger test in `apps/toiletmap-server/test/unit/deploy-workflows.test.ts` in the
same pull request. Then
deploy from Actions, Deploy Production, Run workflow, with `main` selected. A manual run
deploys both workers.

## Previews

`deploy-preview.yml` deploys every pushed branch as `<branch>-toiletmap-server` and
`<branch>-toiletmap-client`. It skips `main`, `postgres-staging`, `renovate/**` and
`dependabot/**`. It sets their Auth0 client secrets with `wrangler secret put` and comments
the URLs on the pull request. Both previews of a branch also get the same `SITE_PROXY_SECRET`,
derived from `AUTH0_CLIENT_SECRET` and the branch name (an HMAC); without that GitHub secret
they get none, and place search stays open. A newer push cancels an older run for the same branch.

A preview's site says "Test version. This is not the live Toilet Map." under its header, and
that changes made there will not affect the live map
([client README](../apps/toiletmap-client/README.md#test-version-notice)).

The server preview also gets `AUTH0_MANAGEMENT_CLIENT_ID` and `AUTH0_MANAGEMENT_CLIENT_SECRET`,
from the `PREVIEW_AUTH0_MANAGEMENT_*` GitHub secrets. They belong to a separate Auth0
machine-to-machine app for previews, authorised on the Management API with `read:users`
only. Never use production's. With them, admins can open `/admin` and signed-in edits go
live, as in production. Without them the deploy warns and removes any that an earlier
deploy set: `/admin` says admin access could not be checked, and every signed-in change is
queued.

A branch gets these secrets only once it contains this step of `deploy-preview.yml`. A push,
or a re-run, uses the workflow file from that branch's own commit. So merge `main` into an
older branch, then push, before you expect `/admin` to open on its preview.

Previews share production's Auth0 tenant, so `read:users` lets any code deployed as a
preview read the production Auth0 user directory (emails, names, last login). Previews
deploy on push to this repository only (a fork's pushes run in the fork, without these
secrets), so only people and apps that can push branches to this repository can deploy one.
Dependency-update branches are skipped.

To cut off every existing preview, rotate the preview app's client secret in Auth0, or
delete the app. Previews then get no new Management tokens. A token already issued works
until it expires (the Management API token lifetime, 24 hours by default). Deleting the
GitHub secrets only affects each preview when it next deploys.

What a preview lacks:

- No `SETTINGS` KV (always `open`), no R2 bucket and no cron.
- No service binding: the preview client calls its server over `PUBLIC_API_URL`.
- Its own Hyperdrive, which points at the staging database, not production
  ([database connection](architecture.md#database-connection)). Previews run no migrations:
  to try a branch's new migration there, run `supabase-migrations-stage.yml` by hand from it.
- Its own rate-limit namespaces
  ([rate limiting](../apps/toiletmap-server/docs/operations/rate-limiting.md#namespaces)).

`teardown-preview.yml` deletes both preview workers when a pull request closes or its branch
is deleted, with the default branch's locked `wrangler`. Reopening a closed pull request does
not redeploy: push a commit.

## Checking the workflows

Every third-party action is pinned to a full commit SHA with its version in a comment
(`uses: actions/checkout@<sha> # v4.4.0`). Renovate keeps those pins and comments up to date
(`pinDigests: true`). The actionlint and zizmor images in the `Workflow Lint` job are pinned
by digest inside `run:` lines. Renovate does not track those: bump them by hand. CI is
read-only (`contents: read`). The other workflows default to no permissions, and each job
asks for what it needs. The `Workflow Lint` CI job runs both linters; locally:

```bash
docker run --rm -v "$PWD:/repo" --workdir /repo rhysd/actionlint:1.7.12
docker run --rm -v "$PWD:/repo:ro" --workdir /repo ghcr.io/zizmorcore/zizmor:1.32.0 --offline .github/workflows
```

## Security scans

`security-scans.yml` runs two jobs on pull requests and pushes to `main`. Neither is required.

- **Secret Scan (gitleaks)** scans only the new commits. Run the workflow by hand (Actions,
  **Run workflow**) to scan all history on every branch. Findings are redacted in the log. A
  real secret must be rotated: removing the commit does not help once it is pushed. Add a
  false positive to `.gitleaksignore` by fingerprint, with a reason.
- **Dependency Scan (OSV)** checks `pnpm-lock.yaml` and the app's `pubspec.lock`. On a pull
  request it fails only for advisories the pull request adds compared with its base
  (`scripts/osv-new-advisories.sh`), and lists the ones already on the base as a warning. On
  `main`, and weekly, it fails for every advisory `osv-scanner.toml` does not accept, so it can
  start failing there with no change to a dependency: a new advisory was published. See
  [When the dependency scan fails](#when-the-dependency-scan-fails).

Bump the image digests by hand, as for the linters above. To run both scans locally, use a
normal clone, not a git worktree:

```bash
docker run --rm -v "$PWD:/repo:ro" ghcr.io/gitleaks/gitleaks:v8.30.1 git /repo --redact --log-opts="--all"
docker run --rm -v "$PWD:/repo:ro" --workdir /repo ghcr.io/google/osv-scanner:v2.7.1 \
  scan source --config osv-scanner.toml --lockfile pnpm-lock.yaml --lockfile apps/toiletmap-app/pubspec.lock
```

### When the dependency scan fails

The log ends with a table: package, installed version, fixed version and a link to each advisory.
On a pull request it is a shorter list, of packages and links; the local command above prints the
table. For each package in it:

1. **Find who uses it**: `pnpm why <package> -r`. Read the advisory for what input it needs
   (often "untrusted input to function X"), and work out whether that can happen here: is the
   package in a worker bundle, or only in build and test tools?
2. **Take the fix if it installs.** It must be at least 14 days old (`minimumReleaseAge` in
   `pnpm-workspace.yaml`; `npm view <package> time` gives the dates).
   - A fix inside the range its parents ask for: `pnpm update <package> -r --depth Infinity`.
     Only `pnpm-lock.yaml` changes.
   - A fix its parents' ranges exclude, but that is compatible: add it to `pnpm.overrides` in
     the root `package.json` (as for `ws`), run `pnpm install`, and remove the override once
     the parents ask for the fixed version themselves.
   - A direct dependency: update it in its `package.json`.
3. **Otherwise accept it for a while**: when the fix is younger than 14 days, is a major
   version the parents cannot use, or does not exist, and the advisory cannot be reached in
   production. Add one `[[IgnoredVulns]]` entry per advisory id to `osv-scanner.toml`, with
   the reason and an `effectiveUntil` date: a week after the fix becomes installable, or about
   a month ahead when there is no fix to wait for. The job fails again on that date, which is
   the reminder to look again. Write above the entries what to check then.
4. **If it can be reached in production and has no fix**, do not ignore it: replace or remove
   the package, or guard the input, and treat it as a vulnerability
   ([SECURITY.md](../SECURITY.md)).
5. **Check and tidy**: run the scan locally (the command above) until it prints
   `No issues found`, run the tests of whatever uses the package, and delete any
   `osv-scanner.toml` entries whose advisory the update fixed.
