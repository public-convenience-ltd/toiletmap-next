# Runbook: rotate credentials

**When:** a secret may have leaked, someone with access leaves, or on a schedule.
**Who:** the owner (each step needs that service's dashboard).

The rule: make the new credential while the old one still works, update every place that
uses it, check each, and only then revoke the old one. Auth0 client secrets cannot overlap,
so they have a gap of a minute or two: have every command ready first.

**If it leaked, revoke first** and accept the downtime, then follow [incident.md](incident.md).

Where secrets live: [deployment](../deployment.md#where-secrets-live).
`pnpm exec wrangler secret list --env production` shows a worker's secret names. To set a
worker secret (it prompts for the value, so it stays out of shell history, and takes effect
without a deploy):

```bash
cd apps/toiletmap-server   # or apps/toiletmap-client
pnpm exec wrangler secret put <NAME> --env production
```

If a GitHub secret also exists in the `production` environment, update that copy too.

## Supabase `postgres` password

**Used by:** GitHub secrets `SUPABASE_PRODUCTION_DB_PASSWORD` (the production `migrate` job)
and `SUPABASE_STAGE_DB_PASSWORD` (staging migrations); the legacy repository's secrets;
the `psql` commands in these runbooks. No user-facing downtime, but until the GitHub secret
is updated the `migrate` job fails, and then nothing deploys.

Each project has its own: production `bdidtbneqztkyuqztmay` (`PRODUCTION_PROJECT_ID` in
`deploy-production.yml`) and staging `lykcwaobnqoeincpwtws` (`STAGE_PROJECT_ID` in
`supabase-migrations-stage.yml`).

1. Check no Hyperdrive config connects as `postgres` (Cloudflare, Hyperdrive, each config's
   user). They should use `toiletmap_web` or a member login (next section).
2. Supabase, the project, Project Settings, Database, **Reset database password**.
   `TODO(owner)`: which password manager keeps it.
3. Update the GitHub secret for that project.
4. Check the GitHub secret. Staging: Actions, "Deploy Staging Supabase Migrations", Run
   workflow, branch `postgres-staging`. Production: run "Deploy Production" by hand from
   `main` (it redeploys `main`, which is harmless); its `migrate` job must pass. To check
   just the password first:

   ```bash
   psql "postgresql://postgres.bdidtbneqztkyuqztmay@aws-0-eu-west-2.pooler.supabase.com:5432/postgres?sslmode=require" -c 'select 1'
   ```

   For staging, use its project ref in the user name.

## `toiletmap_web` database login

**Used by:** the production Hyperdrive config (server binding `HYPERDRIVE`), the preview
Hyperdrive config (staging database), and the legacy site's Vercel env `POSTGRES_URI`.

Every RLS policy is written `TO toiletmap_web`, so changing its password would cut off both
sites at once. Instead add a new login that is a member of `toiletmap_web`, move everything
to it, then switch the old login off. Do staging first, then production.

1. Connect as `postgres` with `psql` (it prompts for the password), and note the current
   role settings:

   ```bash
   psql "postgresql://postgres.<project-ref>@aws-0-eu-west-2.pooler.supabase.com:5432/postgres?sslmode=require"
   ```

   ```sql
   SELECT rolname, rolcanlogin, rolconfig FROM pg_roles WHERE rolname LIKE 'toiletmap_web%';
   ```

2. Create the new login (a new name each time), then give it a long random password with
   `\password`, which prompts and sends only a hash. Do not put the password in SQL: the
   Supabase SQL editor keeps its query history.

   ```sql
   CREATE ROLE toiletmap_web_2027a LOGIN INHERIT IN ROLE toiletmap_web;
   -- Role settings are not inherited: copy each rolconfig entry from step 1, for example
   ALTER ROLE toiletmap_web_2027a SET search_path = <value from step 1>;
   \password toiletmap_web_2027a
   ```

3. Check it sees rows through RLS (a count of 0 means the membership is wrong):

   ```bash
   psql "postgresql://toiletmap_web_2027a.<project-ref>@aws-0-eu-west-2.pooler.supabase.com:5432/postgres?sslmode=require" \
     -c 'select count(*) from public.toilets'
   ```

4. Cloudflare, Hyperdrive, the config: change the origin user and password, keeping host
   and port. Write the user in the same form as the current one (with `.<project-ref>` if it
   has one). No deploy is needed. Check, with `API` set to production's server or any open
   PR's preview server (staging):

   ```bash
   API=https://toiletmap-server.gbtoiletmap.workers.dev
   curl -s "$API/health/ready"
   # /health/ready only runs SELECT 1. Expect a number above 0 (0 means RLS hides the rows):
   curl -s "$API/api/loos/proximity?lat=51.5072&lng=-0.1276" | jq .count
   ```

   If either fails, put the old user and password back in the config: every read and
   write on that database fails while they are wrong.

5. Production only: update `POSTGRES_URI` on the legacy Vercel project and redeploy it.
   Check the legacy map shows toilets.
6. After an hour, check who is still connected:

   ```sql
   SELECT usename, application_name, count(*) FROM pg_stat_activity
   WHERE usename LIKE 'toiletmap_web%' GROUP BY 1, 2;
   ```

   If something you have not updated still uses the old login, update it and wait. If the
   rest are leftover pooled connections and steps 4 and 5 passed, end them:
   `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'toiletmap_web';`
7. Switch the old login off. It stays as the group role the policies name:

   ```sql
   ALTER ROLE toiletmap_web NOLOGIN;   -- undo: ALTER ROLE toiletmap_web LOGIN;
   ```

8. Run the step 4 checks again. Next time, add another member login, then `DROP ROLE` this
   one once nothing uses it.

`TODO(owner)`: confirm which user each Hyperdrive config uses today.

## Auth0 web application client secret

**Used by:** worker secret `AUTH0_CLIENT_SECRET` on both workers; GitHub secret
`AUTH0_CLIENT_SECRET` (copied to preview workers); the legacy site's Vercel env
`AUTH0_CLIENT_SECRET`. Sign-in fails until each has the new value; existing sessions keep
working. `TODO(owner)`: confirm both workers and the previews use the same Auth0 application.

1. Open a terminal in `apps/toiletmap-client` and one in `apps/toiletmap-server`.
2. Auth0, Applications, the web application, Settings, **Rotate** the secret. Copy it.
3. At once: `pnpm exec wrangler secret put AUTH0_CLIENT_SECRET --env production` in both
   terminals; the Vercel env, then redeploy legacy; the GitHub secret.
4. Re-run "Deploy Preview" on each open PR: previews get the secret only when deployed, so
   their sign-in fails until then.
5. Check: sign in and out on the site, on `/admin`, on the legacy site and on one preview.

## Auth0 Management API client secret

**Used by:** server worker secret `AUTH0_MANAGEMENT_CLIENT_SECRET`. While it is wrong, the
server cannot check block status or admin access: signed-in writes are queued and, after
`PERMISSION_GRACE_MS`, `/admin` refuses everyone ([auth](../auth.md#admin-access)).

1. Auth0, Applications, the Management API machine-to-machine application, **Rotate**.
2. `cd apps/toiletmap-server && pnpm exec wrangler secret put AUTH0_MANAGEMENT_CLIENT_SECRET --env production`
3. Check: sign in to `/admin`, and Workers Logs show no "Failed to check whether user is
   blocked".

## Auth0 preview Management app secret

**Used by:** GitHub secret `PREVIEW_AUTH0_MANAGEMENT_CLIENT_SECRET`, which each preview
deploy copies to its server as `AUTH0_MANAGEMENT_CLIENT_SECRET`. A separate app from
production's ([previews](../deployment.md#previews)). Rotating it in Auth0 cuts off every
existing preview's `/admin` at once; that is also the way to cut them off.

1. Auth0, Applications, the previews' machine-to-machine application, **Rotate**.
2. Update the GitHub secret.
3. Re-run "Deploy Preview" on each open PR that needs `/admin`, and check `/admin` opens on
   one.

## Cloudflare API token

**Used by:** GitHub secret `CLOUDFLARE_API_TOKEN` (production deploys, previews and their
teardown).

1. Cloudflare, My Profile, API Tokens: note the current token's permissions, then create a
   new one with the same. `TODO(owner)`: record the permissions here.
2. Update the GitHub secret.
3. Check: re-run the latest "Deploy Preview" of an open PR, or run "Deploy Production" by
   hand from `main` (it redeploys `main`, which is harmless).
4. Delete the old token.

## GitHub OAuth app secret (CMS)

**Used by:** client worker secret `GITHUB_OAUTH_CLIENT_SECRET`. GitHub allows two secrets at
once, so there is no gap.

1. GitHub, public-convenience-ltd, Settings, Developer settings, OAuth Apps, the CMS app,
   **Generate a new client secret**.
2. `cd apps/toiletmap-client && pnpm exec wrangler secret put GITHUB_OAUTH_CLIENT_SECRET --env production`
3. Check: sign in at `/cms` ([CMS](../../apps/toiletmap-client/docs/cms.md#signing-in-with-github)).
4. Delete the old secret.

## Slack webhook

**Used by:** server worker secret `MODERATION_SLACK_WEBHOOK` (queue and feedback alerts).

1. Slack, the app that owns the webhook, Incoming Webhooks, **Add New Webhook** to the same
   channel.
2. `cd apps/toiletmap-server && pnpm exec wrangler secret put MODERATION_SLACK_WEBHOOK --env production`
3. Check: send feedback and see the feedback alert in Slack, then delete it at
   `/admin/feedback`. If no alert comes, look for "Slack alert failed" in the server's logs.

   ```bash
   WWW=https://toiletmap-client.gbtoiletmap.workers.dev
   curl -s -X POST "$WWW/api/feedback" \
     -d 'text=Webhook rotation test, please delete&email=&route=/rotation-test'
   ```

4. Remove the old webhook.

## Site proxy secret

**Used by:** worker secret `SITE_PROXY_SECRET`, the same value on both workers; previews
derive their own from `AUTH0_CLIENT_SECRET`. Rotate it as in
[where secrets live](../deployment.md#where-secrets-live): delete the server's copy first, so
place search stays up throughout.

## Not covered

- `CLOUDFLARE_ACCOUNT_ID`, `AUTH0_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_ID`, and the Hyperdrive
  and KV ids are not secret. `TURNSTILE_SECRET_KEY` is not set.
- `SUPABASE_ACCESS_TOKEN`: no workflow uses it any more. If it is still in the GitHub
  secrets, delete it and revoke the token (supabase.com, Account, Access Tokens).
- The Flutter app's openrouteservice key is built into the app from `lib/env/env.g.dart`,
  which is committed (obfuscated, not encrypted): treat it as public. To replace it, follow
  the [app README](../../apps/toiletmap-app/README.md) and release the app; revoking the old
  key breaks walking directions in older installs.
- The legacy site's own secrets (`AUTH0_SECRET`, `BLOB_READ_WRITE_TOKEN`, `CRON_SECRET`, the
  Decap OAuth app) go away with it: rotate them in Vercel only if they leak.
