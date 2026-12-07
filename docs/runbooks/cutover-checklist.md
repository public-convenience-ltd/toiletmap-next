# Runbook: cutover and rollback

Moves www.toiletmap.org.uk from the legacy Next.js site on Vercel to the client worker, with
the API and `/admin` on `api.toiletmap.org.uk`, then watches it for a week.

**When:** moving the domain, and if the new site fails after the move.
**Who:** the owner. Almost every step needs the registrar, the Cloudflare zone, Auth0, GitHub
settings or Vercel. After the week's watch, cut this page down to the smoke tests.

The `workers.dev` hosts stay on (`workers_dev: true`) until step 7 of
[After the cutover](#after-the-cutover).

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
  inline scripts the hash-based CSP rejects.
- **SSL/TLS: Full (strict).**
- **HTTPS on every subdomain.** The client sends HSTS with `includeSubDomains`.

## Before the cutover

1. **Attach `api.`** to `toiletmap-server`: Workers & Pages, the worker, Settings, Domains &
   Routes, Add, Custom domain. Check it:

   ```bash
   curl -s https://api.toiletmap.org.uk/health/ready
   curl -sI https://api.toiletmap.org.uk/admin | head -3
   ```

2. **Auth0** (Applications, the web application, Settings). Keep the legacy URLs for now.
   - Allowed Callback URLs: `https://www.toiletmap.org.uk/auth/callback`,
     `https://api.toiletmap.org.uk/admin/callback`
   - Allowed Logout URLs and Allowed Web Origins: `https://www.toiletmap.org.uk`
   - Check the Universal Login background still loads from
     `https://www.toiletmap.org.uk/auth0-bg.png` (the client's `public/`).
3. **Only then** merge the config PR (not written yet). It sets `PUBLIC_API_URL`, the
   server's `AUTH0_REDIRECT_URI`, an exact `ALLOWED_ORIGINS`, `__Host-` cookies and
   `GRAPHQL_SUNSET` in `wrangler.jsonc`. Check `api.` is still attached after its deploy.
4. **Dataset export.** Press "Regenerate dataset now" in the admin, or wait for 00:17 UTC.
   Check `latest/manifest.json` has today's `date` and a sensible `rowCount`:

   ```bash
   cd apps/toiletmap-server
   pnpm exec wrangler r2 object get toiletmap-exports/latest/manifest.json --remote --pipe
   ```

5. **Compare with the legacy export.** Run it after 00:17 UTC, so the new files are the
   later ones. The legacy files' URLs are on https://www.toiletmap.org.uk/dataset (they
   change every day). The new ones are
   `https://toiletmap-client.gbtoiletmap.workers.dev/dataset/latest/toilets.{json,csv}`.
   The script takes URLs or downloaded files (a relative path is read from where you run pnpm):

   ```bash
   # Lists the two legacy URLs to paste below.
   curl -s https://www.toiletmap.org.uk/dataset | grep -oE 'https://[^"]*blob[^"]*\.(json|csv)[^"]*' | sort -u
   NEW=https://toiletmap-client.gbtoiletmap.workers.dev/dataset/latest
   pnpm --filter toiletmap-server dataset:compare \
     --legacy-json '<legacy JSON URL>' --new-json "$NEW/toilets.json" \
     --legacy-csv '<legacy CSV URL>' --new-csv "$NEW/toilets.csv"
   ```

   Pass: exit 0, and each section ends with `Equivalent.` The script allows only the
   intended differences listed at its top (CSV formula neutralising, a few rows changed
   between the runs) and prints them as `note` lines ([format notes](../../apps/toiletmap-server/docs/operations/dataset-export.md#file-format)).
   Exit 1 where the only FAIL lines are `rows` and `ids only in ...`, for a few ids, also
   passes if those toilets were added or removed after 00:00 UTC (the listed `updated_at`
   shows when). Any other FAIL line blocks cutover.

6. **Legacy read-only.** The legacy site writes to the same tables as `toiletmap_web`. A
   SELECT-only role would see no rows (every RLS policy is `TO toiletmap_web`), so the legacy
   app needs a flag that refuses its writes and hides add, edit, remove and sign-in.
   Rehearse it on a Vercel preview pointed at the staging database: the map shows toilets
   and an edit is refused. `TODO(owner)`: the flag's name and how to turn it on and off.
7. **Rehearse on `beta.`** and time it. The rollback on the day must be no slower.
   1. Create `beta` pointing at Vercel like `www` (DNS-only) and check it serves the legacy
      site. Add its callback, logout and web-origin URLs in Auth0.
   2. Cut over: delete the `beta` record, then attach `beta.toiletmap.org.uk` to
      `toiletmap-client` as a custom domain.
   3. Run the [smoke tests](#smoke-tests) with `WWW=https://beta.toiletmap.org.uk`. Check an
      edit shows on the map within a minute: the edge cache only runs on a custom domain
      ([read caching](../architecture.md#read-caching)).
   4. Roll back: remove the custom domain, recreate the `beta` record as before, and check
      `curl -sI https://beta.toiletmap.org.uk/` shows `x-vercel-id`.
   5. Fill in the table and fix any step here that did not work as written.

   | Step | Date | Time taken |
   | --- | --- | --- |
   | Cut over (record deleted to site serving) | | |
   | Roll back (domain removed to Vercel serving) | | |

## Cutover day

1. Freeze merges to `main`, or [switch to manual deploys](../deployment.md#switching-to-manual-deploys).
2. Take a [manual backup](restore.md#manual-backup) and note the time.
3. Open the zone export at the `www` and apex records.
4. Turn on legacy read-only. Check the legacy map still loads and an edit is refused.
5. Delete the `www` record, then attach `www.toiletmap.org.uk` to `toiletmap-client` as a
   custom domain. Note the time.
6. Make the apex answer 301 to `https://www.toiletmap.org.uk`, keeping path and query (a
   proxied apex record and a Redirect Rule). `TODO(owner)`: the exact method, after the
   rehearsal.
7. Set the repository variables `PRODUCTION_CLIENT_URL` to `https://www.toiletmap.org.uk` and
   `PRODUCTION_SERVER_URL` to `https://api.toiletmap.org.uk` (GitHub, Settings, Secrets and
   variables, Actions, Variables), so the deploy's smoke check uses them.
8. Set the CMS GitHub OAuth app's callback URL to
   `https://www.toiletmap.org.uk/api/cms-oauth/callback`
   ([CMS sign-in](../../apps/toiletmap-client/docs/cms.md#setting-up-github-sign-in-owner-once)).
9. Run the smoke tests.

## Smoke tests

```bash
WWW=https://www.toiletmap.org.uk
API=https://api.toiletmap.org.uk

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
`/admin` on `api.` and its queue at `/admin/pending`.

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
6. Turn legacy read-only off if the rollback will last more than a few hours.
7. Set the two smoke URL variables back, or delete them for the `workers.dev` defaults.
8. If editors need `/cms` meanwhile, set the CMS OAuth callback to
   `https://toiletmap-client.gbtoiletmap.workers.dev/api/cms-oauth/callback`.
9. Open an [incident](incident.md). Fix on `workers.dev`, then cut over again.

`api.` can stay attached: the legacy site does not use it.

## After the cutover

Check daily for a week. Live logs:

```bash
cd apps/toiletmap-client && pnpm exec wrangler tail toiletmap-client --format pretty
cd apps/toiletmap-server && pnpm exec wrangler tail toiletmap-server --env production --format pretty
```

| Watch | Where | If it looks wrong |
| --- | --- | --- |
| 404s on old URLs | Client analytics and logs | Add a redirect in `src/utils/legacyRedirects.ts` |
| Legacy GraphQL use | Server logs, "Legacy GraphQL request" | Contact the consumer; keep the shim |
| Auth0 errors | Auth0 Monitoring, Logs; `/auth/error` in client logs | Check the callback, logout and origin URLs |
| Moderation queue | `/admin/pending`; the Slack alerts | Review daily; `write_mode` `queue` if vandalism rises |
| CSP reports | `[csp]` lines in client logs | Fix the cause before enforcing |
| 429s | Worker analytics | The limits in `apps/toiletmap-server/wrangler.jsonc` |
| 00:17 UTC export | "Dataset export published"; the date on `/dataset` | [Dataset export](../../apps/toiletmap-server/docs/operations/dataset-export.md#monitoring-and-failures) |
| Vercel certificate | The date noted in [DNS to Cloudflare](#weeks-before-dns-to-cloudflare) | Rollback is impossible after it lapses |

After a quiet week:

1. Remove `https://toiletmap-client.gbtoiletmap.workers.dev` from the server's
   `ALLOWED_ORIGINS` in `env.production`.
2. Remove the legacy URLs from Auth0.
3. Remove the legacy export cron (`/api/cron/daily_export` in the legacy repository's
   `vercel.json`) after seven good new exports. Delete the legacy Blob files under
   `exports/` once they are a couple of weeks stale.
4. Remove the "Until the cutover" note from the [kill-switch runbook](kill-switch.md).
5. Turn on CSP enforcement if the reports are clean
   ([client security](../../apps/toiletmap-client/docs/security.md#report-only)).
6. Raise the DNS TTLs. Consider HSTS `preload` only once every subdomain is HTTPS-only for
   good.
7. Once Flutter testing no longer needs them, set `workers_dev: false` in `env.production` of
   both `wrangler.jsonc` files, and change the `workers.dev` URLs in `docs/runbooks` to
   `www.` or `api.`.
