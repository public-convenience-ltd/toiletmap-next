# Runbook: cutover and rollback

Moves www.toiletmap.org.uk from the legacy Next.js site on Vercel to the client worker, then
watches it for a week. The server stays on its `workers.dev` host: its `wrangler.jsonc` has no
route or custom domain.

**When:** moving the domain, and if the new site fails after the move.
**Who:** the owner. Almost every step needs the registrar, the Cloudflare zone, Auth0, GitHub
settings or Vercel, so none of it is done in code. After the week's watch, cut this page down
to the smoke tests.

## Weeks before: DNS to Cloudflare

The nameservers are Vercel's today, with a `*` wildcard record. Moving them changes nothing
for visitors if every record is copied first.

1. Find the registrar. `TODO(owner)`: registrar, account holder, where the login is.
2. Export the zone (Vercel dashboard, Domains, or `vercel dns ls toiletmap.org.uk`). Keep it
   private: the rollback needs the exact `www` and apex values.
3. Add the zone to the Cloudflare account that runs the workers. Copy every record
   **DNS-only (grey cloud)**, including `*`, `explorer.`, CAA, and any MX, SPF, DKIM or TXT
   records. `TODO(owner)`: is email on this domain?
4. Give each subdomain the wildcard really serves its own record, so nothing depends on `*`.
5. Lower the TTL on `www` and the apex to 300 s.
6. Switch the nameservers at the registrar. Leave the Vercel records alone for 72 hours.
7. Check the old answers still come back:

   ```bash
   dig +short NS toiletmap.org.uk
   dig +short www.toiletmap.org.uk @1.1.1.1
   dig +short www.toiletmap.org.uk @8.8.8.8
   ```

8. Note when Vercel's certificate expires. Vercel cannot renew it once it no longer runs the
   DNS, so the cutover and the rollback week must end well before then.
   `TODO(owner)`: the date.

   ```bash
   echo | openssl s_client -connect www.toiletmap.org.uk:443 -servername www.toiletmap.org.uk 2>/dev/null \
     | openssl x509 -noout -enddate
   ```

## Zone settings

Before any record is proxied:

- **Bot Fight Mode off.** Its challenge breaks the Flutter app and the site's API calls, and
  the free version cannot skip a path.
- **Rocket Loader, Email Address Obfuscation and other script injection off.** They add
  inline scripts the site's enforced, hash-based CSP rejects
  ([client security](../../apps/toiletmap-client/docs/security.md#csp-in-one-page)).
- **SSL/TLS: Full (strict).**
- **HTTPS on every `toiletmap.org.uk` subdomain.** The client sends HSTS with
  `includeSubDomains`.

## Before the cutover

1. **Dataset export, first run.** Press "Regenerate dataset now" in the admin on the server's
   `workers.dev` host, or wait for 00:17 UTC. Check the run logged "Dataset export
   published", and that `latest/manifest.json` has today's `date` and a sensible `rowCount`:

   ```bash
   cd apps/toiletmap-server
   pnpm exec wrangler r2 object get toiletmap-exports/latest/manifest.json --remote --pipe
   ```

2. **Compare with the legacy export.** Download the legacy files from the links on
   https://www.toiletmap.org.uk/dataset and the new ones from
   `https://toiletmap-client.gbtoiletmap.workers.dev/dataset/latest/toilets.{json,csv}`:

   ```bash
   head -1 legacy.csv | cmp - <(head -1 new.csv)          # header identical
   jq length legacy.json new.json                          # row counts
   comm -3 <(jq -r '.[].id' legacy.json | sort) <(jq -r '.[].id' new.json | sort)   # id sets
   jq -n --slurpfile a legacy.json --slurpfile b new.json '
     ($a[0] | INDEX(.id)) as $old | $b[0][] | select($old[.id] != null and $old[.id] != .) |
     .id as $id | {id: $id, fields: [keys[] as $k | select($old[$id][$k] != .[$k]) | $k]}'
   ```

   Pass: identical headers and key order; ids and fields differ only for toilets changed
   between the two runs; CSV cells differ only where formula neutralising applies
   ([dataset export](../../apps/toiletmap-server/docs/operations/dataset-export.md#file-format)).
   A missing column, a field differing on every row, or a large id difference blocks cutover.
3. **Auth0** (Applications, the web application, Settings). Keep the legacy URLs for now.
   - Allowed Callback URLs: add `https://www.toiletmap.org.uk/auth/callback`.
   - Allowed Logout URLs and Allowed Web Origins: add `https://www.toiletmap.org.uk` (the
     logout return URL is the site's origin).
   - Check the Universal Login background still loads from
     `https://www.toiletmap.org.uk/auth0-bg.png` (served from the client's `public/`).
4. **Legacy read-only.** The legacy site writes to the same tables as `toiletmap_web`. A
   SELECT-only role would see no rows (every RLS policy is `TO toiletmap_web`), so the legacy
   app needs a flag that refuses its writes and hides add, edit, remove and sign-in.
   Rehearse it on a Vercel preview pointed at the staging database: the map shows toilets
   and an edit is refused. `TODO(owner)`: the flag's name and how to turn it on and off.
5. **Rehearse on `beta.`** and time it. The rollback on the day must be no slower.
   1. Create `beta` pointing at Vercel like `www` (DNS-only) and check it serves the legacy
      site. Add its callback, logout and web-origin URLs in Auth0.
   2. Cut over: delete the `beta` record, then attach `beta.toiletmap.org.uk` to
      `toiletmap-client` as a custom domain (Workers & Pages, the worker, Settings, Domains &
      Routes, Add, Custom domain).
   3. Run the [smoke tests](#smoke-tests) with `WWW=https://beta.toiletmap.org.uk`.
   4. Roll back: remove the custom domain, recreate the `beta` record as before, and check
      `curl -sI https://beta.toiletmap.org.uk/` shows `x-vercel-id`.
   5. Fill in the table and fix any step here that did not work as written.

   | Step | Date | Time taken |
   | --- | --- | --- |
   | Cut over (record deleted to site serving) | | |
   | Roll back (domain removed to Vercel serving) | | |

Any time before or after: set `SITE_PROXY_SECRET` on both workers, client first, so place
search answers only the site ([where secrets live](../deployment.md#where-secrets-live)).

## Cutover day

1. Freeze merges to `main`, or [switch to manual deploys](../deployment.md#switching-to-manual-deploys).
   If the client must be deployed today, use `pnpm run deploy` or the workflow, never a plain
   build: a plain build has no `API` binding and no production `_headers` HSTS.
2. Take a [manual backup](restore.md#manual-backup) and note the time.
3. Open the zone export at the `www` and apex records.
4. Turn on legacy read-only. Check the legacy map still loads and an edit is refused.
5. Delete the `www` record, then attach `www.toiletmap.org.uk` to `toiletmap-client` as a
   custom domain. Note the time.
6. Make the apex answer 301 to `https://www.toiletmap.org.uk`, keeping path and query (a
   proxied apex record and a Redirect Rule). `TODO(owner)`: the exact method, after the
   rehearsal.
7. Set the repository variable `PRODUCTION_CLIENT_URL` to `https://www.toiletmap.org.uk`
   (GitHub, Settings, Secrets and variables, Actions, Variables), so the deploy's smoke check
   uses it. Leave `PRODUCTION_SERVER_URL` unset until the server has its own hostname.
8. Point the CMS GitHub OAuth app's callback URL at
   `https://www.toiletmap.org.uk/api/cms-oauth/callback` (the legacy `/api/decap-oauth/*`
   URLs redirect there; [CMS sign-in](../../apps/toiletmap-client/docs/cms.md#setting-up-github-sign-in-owner-once)).
   Not before: `/cms` signs in through the origin it was opened on, so until now that is
   the `workers.dev` host.
9. Run the [smoke tests](#smoke-tests).

## Smoke tests

The deploy's `smoke` job checks the home page, `/health/ready`, the map's data, the proximity
API and legacy GraphQL ([deployment](../deployment.md#what-runs-on-merge-in-order)). These go
further:

```bash
WWW=https://www.toiletmap.org.uk
API=https://toiletmap-server.gbtoiletmap.workers.dev

curl -s -o /dev/null -w '%{http_code} home\n' "$WWW/"
curl -s "$API/health/ready"; echo
curl -s "$WWW/api/loos/proximity?lat=51.5072&lng=-0.1276" | jq '.count'
# The Flutter app's legacy GraphQL URL: expect null, then a number
curl -s -G "$WWW/api/" \
  --data-urlencode 'query={loosByProximity(from:{lat:51.5072,lng:-0.1276,maxDistance:500}){id name}}' \
  | jq '.errors, (.data.loosByProximity | length)'
# Feedback as the Flutter app sends it: expect {"ok":true,...}. Delete it at $API/admin/feedback.
curl -s -X POST "$WWW/api/feedback" -d 'text=Cutover smoke test, please delete&email=&route=/smoke'
curl -sI "$WWW/dataset/latest/toilets.csv" | grep -iE '^(HTTP|content-type)'
curl -sI https://toiletmap.org.uk/ | grep -iE '^(HTTP|location)'       # 301 to www
curl -sI "$WWW/map/-0.1276/51.5072" | grep -iE '^(HTTP|location)'     # legacy map link
```

Curl a few more from the [redirect table](../../apps/toiletmap-client/docs/security.md#legacy-url-redirects).
Then, on a phone and a desktop: sign in and out; a signed-in edit (live) and a signed-out
edit (queued); report a toilet closed, then restore it; `/dataset` downloads; `/cms` sign-in;
`/admin` on the server's host and its queue at `/admin/pending`.

## Rollback

**Bad data, site working:** do not move DNS. Use the [kill switch](kill-switch.md).

**Bad deploy:** roll the worker back ([deployment](../deployment.md#rolling-back)).

**Site broken for many people and not fixable in about 30 minutes** (sign-in, the map, the
Flutter app): point `www` back at Vercel.

1. Set `write_mode` to `read-only` ([kill switch](kill-switch.md)), so only one app writes
   once legacy reopens.
2. Remove the `www.toiletmap.org.uk` custom domain from `toiletmap-client`.
3. Recreate the `www` record exactly as in the zone export (DNS-only).
4. Remove the apex redirect and restore the apex record from the export.
5. Check `curl -sI https://www.toiletmap.org.uk/` shows `x-vercel-id` and the legacy map
   loads.
6. Turn legacy read-only off if the rollback will last more than a few hours. Its export
   cron is still running (it is removed only after a quiet week).
7. Delete the `PRODUCTION_CLIENT_URL` variable, so the smoke check uses `workers.dev` again.
8. If editors need `/cms` meanwhile, set the CMS OAuth callback to
   `https://toiletmap-client.gbtoiletmap.workers.dev/api/cms-oauth/callback`.
9. Open an [incident](incident.md). Fix on `workers.dev`, then cut over again.

## After the cutover

Check daily for a week. Live logs, one terminal each:

```bash
pnpm --filter toiletmap-client exec wrangler tail toiletmap-client --format pretty
pnpm --filter toiletmap-server exec wrangler tail toiletmap-server --env production --format pretty
```

| Watch | Where | If it looks wrong |
| --- | --- | --- |
| 404s on old URLs | The zone's analytics, by status code (the client does not log 404s) | Add a redirect in `apps/toiletmap-client/src/utils/legacyRedirects.ts` |
| Legacy GraphQL use | Server logs, "Legacy GraphQL request" | Contact the consumer; keep the shim |
| Auth0 errors | Auth0 dashboard, Monitoring, Logs | Check the callback, logout and origin URLs |
| Moderation queue | `/admin/pending`; the Slack alerts | Review daily; `write_mode` `queue` if vandalism rises |
| CSP reports | `[csp]` lines in client logs | Fix the cause ([client security](../../apps/toiletmap-client/docs/security.md#report-only)) |
| 429s | Server logs, "Rate limit exceeded" | The `ratelimits` in `apps/toiletmap-server/wrangler.jsonc` |
| 00:17 UTC export | "Dataset export published"; the date on `/dataset` | [Dataset export](../../apps/toiletmap-server/docs/operations/dataset-export.md#monitoring-and-failures) |
| Vercel certificate | The date noted in [DNS to Cloudflare](#weeks-before-dns-to-cloudflare) | Rollback is impossible after it lapses |

After a quiet week:

1. In the server's `env.production`: set `PUBLIC_SITE_URL` to `https://www.toiletmap.org.uk`,
   so the admin's add and edit links go to the real domain, and remove
   `https://toiletmap-client.gbtoiletmap.workers.dev` from `ALLOWED_ORIGINS`. (Wildcards
   were never allowed: they are ignored.)
2. Remove the legacy URLs from Auth0.
3. Remove the legacy export cron (`0 0 * * *` → `/api/cron/daily_export` in the legacy
   repository's `vercel.json`) after seven good new exports. Delete the legacy Blob files
   under `exports/` once they are a couple of weeks stale.
4. Remove the "Until the cutover" notes: in the [kill-switch runbook](kill-switch.md),
   [deployment](../deployment.md#migrations) and [architecture](../architecture.md#database-connection).
5. The site's CSP is already enforced: keep the zone features that inject scripts off, and
   enforce the CMS policy after a clean signed-in session
   ([client security](../../apps/toiletmap-client/docs/security.md#report-only)).
6. Raise the DNS TTLs. Consider HSTS `preload` only once every subdomain is HTTPS-only for
   good.
7. Once Flutter testing no longer needs it, set `workers_dev: false` in the client's
   `env.production`, and change the client's `workers.dev` URLs in `docs/runbooks` to `www.`.
   Keep it on for the server until the server has its own hostname. When it gets one, point
   these at it before turning its `workers_dev` off:
   - `AUTH0_REDIRECT_URI` in the server's `env.production` (and the Auth0 application's
     callback URL). Its origin is also the admin link in cron Slack messages
     (`adminOriginFromEnv`).
   - `PUBLIC_API_URL` in the client's `env.production`.
   - `openApiServers` in `apps/toiletmap-server/src/docs/config.ts`, and `API_BASE_URL` in
     `apps/toiletmap-client/src/utils/developerApi.ts` (the `/developers` page) with it, then
     `pnpm --filter toiletmap-server docs:generate`.
   - The repository variable `PRODUCTION_SERVER_URL`, and the server URLs in `docs/runbooks`
     (the kill-switch runbook's [check](kill-switch.md#check-it-took-effect) among them).
