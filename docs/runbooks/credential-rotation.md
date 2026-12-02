# Runbook: rotate credentials

Use this when a secret may have leaked, when someone with access leaves, or on a schedule.
Every rotation follows the same shape:

1. Find every place the credential is used (the table below).
2. Make the new credential **while the old one still works**, where the service allows it.
3. Update every place, then check each one.
4. Only then revoke the old credential.

Where a service cannot hold two credentials at once (the Auth0 client secrets), there is a
short gap: do it at a quiet hour with every command ready.

If the credential **has leaked**, revoke first and accept the downtime: an outage is better
than an attacker with access. Then follow [incident.md](incident.md).

## Where each credential is used

Names only. `pnpm exec wrangler secret list` shows a worker's secret names, never values.

| Credential | Used by |
| --- | --- |
| Supabase `postgres` password (production) | GitHub secret `SUPABASE_PRODUCTION_DB_PASSWORD` (the `migrate` job of `deploy-production.yml`); the legacy repo's secrets until they are deleted (S0, H2); maintainers' local `.env` files. |
| Supabase `postgres` password (staging) | GitHub secret `SUPABASE_STAGE_DB_PASSWORD` (`supabase-migrations-stage.yml`); the legacy repo. |
| Supabase access token | GitHub secret `SUPABASE_ACCESS_TOKEN` (both migration workflows); the legacy repo; anyone's local `supabase login`. |
| `toiletmap_web` database login | Hyperdrive `2bd669c375c645ff9f22fe6418adecc3` (production server worker, binding `HYPERDRIVE`); Hyperdrive `76495702444d42eabef517af22808967` (preview workers, staging database); Vercel env `POSTGRES_URI` on the legacy site. |
| Auth0 web application client secret | Client worker secret `AUTH0_CLIENT_SECRET`; server worker secret `AUTH0_CLIENT_SECRET`; GitHub secret `AUTH0_CLIENT_SECRET` (copied to every preview worker by `deploy-preview.yml`); Vercel env `AUTH0_CLIENT_SECRET` (legacy). |
| Auth0 Management API (M2M) client secret | Server worker secret `AUTH0_MANAGEMENT_CLIENT_SECRET` (production). The deploy refuses to run without it. |
| Cloudflare API token | GitHub secret `CLOUDFLARE_API_TOKEN` (`deploy-production.yml`, `deploy-preview.yml`, `teardown-preview.yml`). |
| GitHub OAuth app (CMS sign-in) | Client worker secrets `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET` (production). |
| Slack incoming webhook (moderation and feedback alerts) | Server worker secret `MODERATION_SLACK_WEBHOOK`. The legacy site has its own, Vercel env `SLACK_FEEDBACK_WEBHOOK`. |

Not secrets: `CLOUDFLARE_ACCOUNT_ID`, `AUTH0_CLIENT_ID`, the Hyperdrive and KV ids, the
Supabase project refs. `TURNSTILE_SECRET_KEY` is not set anywhere yet.

Legacy-only secrets (Vercel env `AUTH0_SECRET`, `BLOB_READ_WRITE_TOKEN`, `CRON_SECRET`,
`DECAP_OAUTH_GITHUB_CLIENT_*`) go away with the Vercel project in S10. Rotate them only if
they leak.

`TODO(owner)`: confirm the table against the dashboards once (Hyperdrive origin users, the
Vercel env list, which Auth0 application each worker's `AUTH0_CLIENT_ID` belongs to) and fix
anything that differs. The production workers are `toiletmap-server` and `toiletmap-client`.

Setting a worker secret (it prompts for the value, so the value stays out of shell history,
and takes effect at once without a deploy):

```bash
cd apps/toiletmap-server   # or apps/toiletmap-client
pnpm exec wrangler secret put <NAME> --env production
```

---

## Supabase `postgres` password **[Owner]**

Only the migration workflows use it, so there is no user-facing downtime.

1. Check nothing else connects as `postgres`: in the Cloudflare dashboard, open both
   Hyperdrive configs and check the user. Expect `toiletmap_web` (or a member role, below),
   never `postgres`. If one does use `postgres`, move it to a member role first.
2. Supabase dashboard, the project, Project Settings, Database, **Reset database password**.
   Store the new one in the password manager (`TODO(owner)`: which one).
3. GitHub, Settings, Secrets and variables, Actions: update
   `SUPABASE_PRODUCTION_DB_PASSWORD` (or `SUPABASE_STAGE_DB_PASSWORD`). If the `production`
   environment has its own copy, update that one too.
4. Check: for staging, run "Deploy Staging Supabase Migrations" from the Actions tab (a
   no-op when nothing is pending). For production, either wait for the next merge's
   `migrate` job or check by hand:

   ```bash
   psql "postgresql://postgres.bdidtbneqztkyuqztmay@aws-0-eu-west-2.pooler.supabase.com:5432/postgres?sslmode=require" -c 'select 1'
   ```

   (psql asks for the password.) Staging's project ref is `lykcwaobnqoeincpwtws`.
5. Tell maintainers to update their local `.env` files.

## Supabase access token **[Owner]**

A personal token, tied to one person's Supabase account. Rotate it when that person leaves.

1. supabase.com, Account, Access Tokens: generate a new token.
2. Update the GitHub secret `SUPABASE_ACCESS_TOKEN` (and the `production` environment copy,
   if there is one).
3. Run "Deploy Staging Supabase Migrations" by hand. It must pass the `supabase link` step.
4. Revoke the old token on the same page.

## `toiletmap_web` login (zero downtime) **[Owner]**

The production server and the legacy site both connect as `toiletmap_web`, and every RLS
policy is written `TO toiletmap_web`. Changing that role's password would cut both off until
each was updated. Instead, create a new login role that is a **member** of `toiletmap_web`:
it gets the same grants and policies, and the old login can be switched off once nothing
uses it.

Do it on **staging first** (preview workers use it), then production.

1. In the Supabase SQL editor, as `postgres`, see the current settings to copy:

   ```sql
   SELECT rolname, rolcanlogin, rolconfig FROM pg_roles WHERE rolname LIKE 'toiletmap_web%';
   ```

2. Create the new login. Pick the name and a long random password; keep the password in the
   password manager only.

   ```sql
   CREATE ROLE toiletmap_web_2027a LOGIN INHERIT PASSWORD '<new password>' IN ROLE toiletmap_web;
   -- Role settings are not inherited: copy rolconfig from step 1, for example
   ALTER ROLE toiletmap_web_2027a SET search_path = <the value from step 1>;
   ```

3. Check it can read through RLS. From a terminal:

   ```bash
   psql "postgresql://toiletmap_web_2027a.<project-ref>@aws-0-eu-west-2.pooler.supabase.com:5432/postgres?sslmode=require" \
     -c 'select count(*) from public.toilets'
   ```

   A count of 0 means it is not seeing rows: stop and check the membership.
   `TODO(owner)`: confirm the host, port and user format each Hyperdrive config uses today,
   and keep the same ones (only the user and password change).
4. Point Hyperdrive at it: Cloudflare dashboard, Hyperdrive, the config, edit the origin user
   and password. (Or `pnpm exec wrangler hyperdrive update <id> --origin-user ... --origin-password ...`,
   but that puts the password in shell history.) No deploy is needed. Check the server on
   that database:

   ```bash
   # Staging (Hyperdrive 7649...): any open PR's preview server, linked in the PR's
   # "Cloudflare Preview Deployed" comment
   curl -s https://<branch>-toiletmap-server.gbtoiletmap.workers.dev/health/ready
   # Production (Hyperdrive 2bd6...)
   curl -s https://toiletmap-server.gbtoiletmap.workers.dev/health/ready
   ```

5. Production only: update Vercel env `POSTGRES_URI` on the legacy project and **redeploy**
   it (Vercel only applies env changes to new deployments). Check the legacy map loads with
   toilets on it.
6. Wait an hour, then check no session still uses the old login:

   ```sql
   SELECT usename, application_name, count(*) FROM pg_stat_activity
   WHERE usename LIKE 'toiletmap_web%' GROUP BY 1, 2;
   ```

   Step 7 only blocks new logins, so deal with any row still showing `toiletmap_web` itself:
   - If `application_name` points at something you have not updated, update it (as in
     steps 4 and 5) and wait again.
   - If they are only leftover pooled connections (Hyperdrive or Vercel), and the checks in
     steps 4 and 5 pass on the new login, end them:

     ```sql
     SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'toiletmap_web';
     ```

   Run the query again. When only the new login shows, go on.

7. Switch the old login off. It stays as the group role the policies point at:

   ```sql
   ALTER ROLE toiletmap_web NOLOGIN;
   ```

   Undo: `ALTER ROLE toiletmap_web LOGIN;`
8. Smoke-test both sites again. Next rotation: repeat with a new member role, then
   `DROP ROLE` the previous member once nothing uses it.

## Auth0 web application client secret **[Owner]**

Auth0's **Rotate** replaces the secret at once, so sign-in fails everywhere until each
consumer has the new value. Expect a few minutes of failed sign-ins; existing sessions keep
working. Have both terminals ready (`apps/toiletmap-client`, `apps/toiletmap-server`) before
you press it.

1. Auth0 dashboard, Applications, the web application, Settings, **Rotate** the client secret.
   Copy the new value.
2. At once, in this order:
   - client worker: `pnpm exec wrangler secret put AUTH0_CLIENT_SECRET --env production`
   - server worker: the same command in `apps/toiletmap-server`
   - Vercel env `AUTH0_CLIENT_SECRET` on the legacy project, then redeploy it
   - GitHub secret `AUTH0_CLIENT_SECRET` (previews pick it up on their next push)
3. Check: sign in and out on the site, sign in to `/admin` on the server, sign in on the
   legacy site.

Plan note: S4 gives previews their own Auth0 application. Once that exists, the GitHub
secret holds the preview app's secret instead and this list loses one entry.

## Auth0 Management API client secret **[Owner]**

While the server has a wrong value, it cannot confirm block status, so signed-in writes are
queued and `/admin` refuses admins (it fails closed). Keep the gap short.

1. Auth0 dashboard, Applications, the Management API M2M application, **Rotate** the secret.
2. `cd apps/toiletmap-server && pnpm exec wrangler secret put AUTH0_MANAGEMENT_CLIENT_SECRET --env production`
3. Check: sign in to `/admin` on the server (it only lets you in once the Management API
   confirms your `access:admin`), then search for your own account in `/admin/users/admin`.

## Cloudflare API token **[Owner]**

1. Cloudflare dashboard, API Tokens: open the current token and note its permissions and
   resources. Create a new token with the same ones (`TODO(owner)`: record them here).
2. Update the GitHub secret `CLOUDFLARE_API_TOKEN` (repository level; also the `production`
   environment copy once S0 step 6 adds a separate production token).
3. Check: re-run the latest "Deploy Preview" run of an open PR. For the production token,
   run "Deploy Production" by hand from `main` (it deploys `main` to both workers, which is
   harmless).
4. Delete the old token.

## GitHub OAuth app secret (CMS) **[Owner]**

GitHub lets an OAuth app hold two client secrets, so this has no downtime.

1. GitHub, public-convenience-ltd, Settings, Developer settings, OAuth Apps, the CMS app,
   **Generate a new client secret**.
2. `cd apps/toiletmap-client && pnpm exec wrangler secret put GITHUB_OAUTH_CLIENT_SECRET --env production`
3. Check: sign in at `/cms`.
4. Delete the old secret in the OAuth app.

See [the CMS doc](../../apps/toiletmap-client/docs/cms.md) for how the app is set up.

## Slack webhook

1. Slack, the app that owns the webhook, Incoming Webhooks: **Add New Webhook** to the same
   channel.
2. `cd apps/toiletmap-server && pnpm exec wrangler secret put MODERATION_SLACK_WEBHOOK --env production`
3. Check: send a feedback message and see it arrive in Slack, then delete it at
   `/admin/feedback`.

   ```bash
   curl -s -X POST https://toiletmap-client.gbtoiletmap.workers.dev/api/feedback \
     -d 'text=Webhook rotation test, please delete&email=&route=/rotation-test'
   ```

4. Remove the old webhook in Slack.

## After any rotation

- Write the date and what was rotated in the incident log or the ops log
  (`TODO(owner)`: where the ops log lives).
- If the rotation was because of a leak, finish the review in [incident.md](incident.md).
