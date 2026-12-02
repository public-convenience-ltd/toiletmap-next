# Runbook: cutover and rollback

Moves `www.toiletmap.org.uk` from the legacy Next.js site (Vercel) to the new workers
(`toiletmap-client` for the site, `toiletmap-server` on `api.`), then watches it for a week.
This is plan stages S8 (prep) and S9 (the day). Almost every step is **[Owner]**.

Today the new site runs only on `workers.dev`:

| | Now | After cutover |
| --- | --- | --- |
| Site | `toiletmap-client.gbtoiletmap.workers.dev` | `www.toiletmap.org.uk` (apex 301s to it) |
| API and `/admin` | `toiletmap-server.gbtoiletmap.workers.dev` | `api.toiletmap.org.uk` |
| Legacy site | `www.toiletmap.org.uk` (Vercel) | Vercel only, read-only, kept for rollback until S10 |

The `workers.dev` hosts stay on through the rollback week (`workers_dev: true` in both
`wrangler.jsonc` files). [Client security, Cutover checklist](../../apps/toiletmap-client/docs/security.md#cutover-checklist-owner-actions-not-code)
lists the code-side items; this runbook is the order to do them in.

## Weeks before: move DNS to Cloudflare (S8) **[Owner]**

The domain's nameservers are Vercel's today, with a `*` wildcard record. Moving them changes
nothing for visitors if every record is copied first.

1. **Find the registrar.** `TODO(owner)`: registrar, account holder, and where the login is.
2. **Export the zone.** Vercel dashboard (Domains, `toiletmap.org.uk`) or
   `vercel dns ls toiletmap.org.uk`. Save the full list somewhere private; the rollback needs
   the exact `www` and apex values.
3. **Recreate it in Cloudflare.** Add the zone to the Cloudflare account that runs the
   workers. Copy every record **DNS-only (grey cloud)**, including `*`, `explorer.`, CAA,
   and any MX, SPF, DKIM or verification TXT records (`TODO(owner)`: is email on this
   domain?).
4. **Give real subdomains their own records.** List which names the wildcard actually serves
   (Vercel's domain list, analytics) and add an explicit record for each, so nothing depends on
   `*` after cutover.
5. **Lower the TTL** on `www` and the apex to 300 s.
6. **Switch the nameservers** at the registrar to the two Cloudflare gives you. Leave the
   Vercel DNS records in place for at least 72 hours.
7. **Check** from a few resolvers that the old answers still come back:

   ```bash
   dig +short NS toiletmap.org.uk
   dig +short www.toiletmap.org.uk @1.1.1.1
   dig +short www.toiletmap.org.uk @8.8.8.8
   ```

8. **Note Vercel's certificate expiry.** Vercel cannot renew its wildcard certificate once it
   no longer runs the DNS. Cutover and the whole rollback week must fall well before this date:

   ```bash
   echo | openssl s_client -connect www.toiletmap.org.uk:443 -servername www.toiletmap.org.uk 2>/dev/null \
     | openssl x509 -noout -enddate
   ```

   Expiry: `TODO(owner)`.

## Zone settings (S8) **[Owner]**

In the Cloudflare zone, before any record is proxied:

- **Bot Fight Mode off.** Its challenge would break the Flutter app and the site's own API
  calls. The free Bot Fight Mode cannot be skipped for a path: WAF custom rules and Page
  Rules do not apply to it. (On a Pro or higher plan, Super Bot Fight Mode with a WAF skip
  rule for `/api` is the alternative.)
- **Rocket Loader, Email Address Obfuscation and other script injection off.** They add inline
  scripts that the hash-based CSP would report (and later block).
- **SSL/TLS mode: Full (strict).**
- **HTTPS on every subdomain** checked before relying on HSTS `includeSubDomains`.

## Attach `api.` and merge the config PR (S8) **[Owner]**

1. Attach `api.toiletmap.org.uk` to the **toiletmap-server** worker: dashboard, Workers &
   Pages, `toiletmap-server`, Settings, Domains & Routes, Add, Custom domain. Cloudflare
   creates the DNS record and certificate.
2. Check it before anything depends on it:

   ```bash
   curl -s https://api.toiletmap.org.uk/health/ready
   curl -sI https://api.toiletmap.org.uk/admin | head -3
   ```

3. Add to the Auth0 web application (Applications, Settings):
   - Allowed Callback URLs: `https://www.toiletmap.org.uk/auth/callback`,
     `https://api.toiletmap.org.uk/admin/callback`
   - Allowed Logout URLs: `https://www.toiletmap.org.uk`
   - Allowed Web Origins: `https://www.toiletmap.org.uk`

   Keep the legacy site's URLs until S10.
4. **Only then** merge the config PR (`TODO`: link it once it exists). It sets
   `PUBLIC_API_URL`, the server's `AUTH0_REDIRECT_URI`, an exact `ALLOWED_ORIGINS`,
   `__Host-` cookies and `GRAPHQL_SUNSET`, all in `wrangler.jsonc`, never in the dashboard.
5. If the custom domain was attached in the dashboard rather than in `wrangler.jsonc`, check
   it is still attached after that PR's deploy.

## Rehearse on `beta.` (S8) **[Owner]**

Do the real cutover steps on `beta.toiletmap.org.uk` and time them. Fill in the table as you
go; the rollback on the day must take no longer than the rehearsal did.

1. Create `beta` in Cloudflare pointing at Vercel, as `www` does today (DNS-only). Check
   it serves the legacy site.
2. Add `https://beta.toiletmap.org.uk/auth/callback` (callback) and
   `https://beta.toiletmap.org.uk` (logout and web origin) in Auth0. The site calls the API
   through its own `/api` proxy, so the server's `ALLOWED_ORIGINS` should not need `beta`; if
   the browser console shows a CORS error, it does (a small PR, reverted after).
3. **Cut over `beta`.** Delete the `beta` DNS record, then attach `beta.toiletmap.org.uk` to
   the **toiletmap-client** worker as a custom domain.
4. Run the [smoke tests](#smoke-tests) with `WWW=https://beta.toiletmap.org.uk`, and do the
   browser checks: sign in, edit, sign out. Check the edge cache works on the real zone
   (the plan's Phase 2 freshness checks).
5. **Roll back `beta`.** Remove the custom domain from `toiletmap-client`, then recreate the
   `beta` record exactly as in step 1. Check with `curl -sI https://beta.toiletmap.org.uk/`
   that the response is from Vercel again (an `x-vercel-id` header).
6. Write the times below and any step that did not work as written, then fix this runbook.

| Step | Rehearsal date | Time taken |
| --- | --- | --- |
| Cut over (record deleted to site serving) | | |
| Roll back (custom domain removed to Vercel serving) | | |

## Legacy read-only (S8, rehearsed) **[Owner]**

The legacy site writes to the same production database. On the day it must stop writing,
while still showing the map. A new SELECT-only database role would see **no rows**, because
every RLS policy is `TO toiletmap_web`; the plan is a code flag in the legacy app that
rejects its three mutations and hides add, edit, remove and sign-in.

- `TODO(owner)`: the flag's name and how to turn it on and off, once the legacy PR exists.
- Rehearse on a Vercel preview pointed at the **staging** database. The map must render
  with toilets on it, and an edit must be refused.

## Cutover day (S9)

### Before

1. Freeze merges to `main` (tell everyone; `TODO(owner)`: or switch to manual deploys, see
   [../deployment.md](../deployment.md#switching-to-manual-deploys)).
2. Tick every box of the launch gate in the plan.
3. Take a manual backup and note the PITR time ([restore.md](restore.md#manual-backup-before-cutover-and-before-risky-changes)).
4. Have the zone export open with the exact `www` and apex values for the rollback.

### Cut over **[Owner]**

1. **Legacy read-only on.** Check the legacy site still shows the map and refuses an edit.
2. **`www`:** delete the `www` record (Vercel), then attach `www.toiletmap.org.uk` to the
   **toiletmap-client** worker as a custom domain. Note the time.
3. **Apex:** make `toiletmap.org.uk` answer `301` to `https://www.toiletmap.org.uk` with the
   path and query kept (for example a proxied apex record plus a Cloudflare Redirect Rule).
   `TODO(owner)`: record the exact method after the rehearsal.
4. **Smoke check URLs:** set the repository variables `PRODUCTION_CLIENT_URL` to
   `https://www.toiletmap.org.uk` and `PRODUCTION_SERVER_URL` to `https://api.toiletmap.org.uk`
   (GitHub, Settings, Secrets and variables, Actions, Variables).
5. **CMS sign-in:** in the CMS GitHub OAuth app (GitHub, public-convenience-ltd, Settings,
   Developer settings, OAuth Apps), set the **Authorization callback URL** to
   `https://www.toiletmap.org.uk/api/cms-oauth/callback`, or check it already is. If it was
   registered against `workers.dev` ([CMS doc](../../apps/toiletmap-client/docs/cms.md#setting-up-github-sign-in-owner-once)),
   `/cms` sign-in on `www` fails until it is changed.
6. Run the smoke tests below, then the browser checks.

## Smoke tests

```bash
WWW=https://www.toiletmap.org.uk
API=https://api.toiletmap.org.uk

curl -s -o /dev/null -w '%{http_code} home\n' "$WWW/"
curl -s "$API/health/ready"; echo
curl -s "$WWW/api/loos/proximity?lat=51.5072&lng=-0.1276" | jq '.count'
# The Flutter app's legacy GraphQL URL: expect "null" then a number
curl -s -G "$WWW/api/" \
  --data-urlencode 'query={loosByProximity(from:{lat:51.5072,lng:-0.1276,maxDistance:500}){id name}}' \
  | jq '.errors, (.data.loosByProximity | length)'
# Feedback the way the Flutter app sends it (a form, no Origin): expect {"ok":true,...}.
# Delete it afterwards at $API/admin/feedback.
curl -s -X POST "$WWW/api/feedback" -d 'text=Cutover smoke test, please delete&email=&route=/smoke'
curl -sI "$WWW/dataset/latest/toilets.csv" | grep -iE '^(HTTP|content-type)'
curl -sI https://toiletmap.org.uk/ | grep -iE '^(HTTP|location)'          # 301 to www
curl -sI "$WWW/map/-0.1276/51.5072" | grep -iE '^(HTTP|location)'        # legacy map link
curl -sI "$WWW/explorer" | grep -iE '^(HTTP|location)'                   # to /dataset
```

The full redirect table is in [client security, Legacy URL redirects](../../apps/toiletmap-client/docs/security.md#legacy-url-redirects);
curl a few more from it.

In a browser (phone and desktop):

- sign in and out;
- a signed-in edit (goes live) and a signed-out edit (sent for review);
- report a toilet as closed, then restore it;
- `/dataset` downloads;
- `/cms`: sign in with GitHub;
- `/admin` on `api.`: sign in, open the queue at `/admin/pending`.

## Rollback

**Data problem, site working:** do **not** move DNS. Use the kill switch
([kill-switch.md](kill-switch.md)): `queue` holds non-admin writes for review, `read-only`
stops them.

**Site broken for many people and not fixable in about 30 minutes** (sign-in broken, map not
loading, the Flutter app failing): point `www` back at the legacy site. **[Owner]**

1. Set `write_mode` to `read-only` so only one app writes once legacy reopens.
2. Remove the `www.toiletmap.org.uk` custom domain from `toiletmap-client`.
3. Recreate the `www` record exactly as in the zone export (DNS-only).
4. Undo the apex redirect and restore the apex record from the export.
5. Check `curl -sI https://www.toiletmap.org.uk/` shows `x-vercel-id`, and the legacy map
   loads.
6. Turn legacy read-only **off** if the rollback will last more than a few hours.
7. Set the two smoke URL variables back (or delete them for the `workers.dev` defaults).
8. If the rollback will last and editors need `/cms`, set the CMS OAuth app's callback back
   to `https://toiletmap-client.gbtoiletmap.workers.dev/api/cms-oauth/callback` and have them
   use `/cms` there. Change it back to `www` when you cut over again.
9. Open an incident ([incident.md](incident.md)) and fix forward on `workers.dev`. Cut over
   again only after the fix has been checked there.

`api.` can stay attached during a rollback: nothing on the legacy site uses it.

## The 7-day watch

Check daily for a week. Worker logs: Cloudflare dashboard, Workers & Pages, the worker,
Logs, or live:

```bash
cd apps/toiletmap-client && pnpm exec wrangler tail toiletmap-client --format pretty
cd apps/toiletmap-server && pnpm exec wrangler tail toiletmap-server --env production --format pretty
```

| Watch | Where | If it looks wrong |
| --- | --- | --- |
| 404s on old URLs | Client worker analytics and logs (status 404) | Add a redirect in `src/utils/legacyRedirects.ts` and its table. |
| Legacy GraphQL use | Server logs for `/api/graphql` (and the S8 Analytics Engine counter, if built) | Contact the consumer; keep the shim. |
| Auth0 errors | Auth0 dashboard, Monitoring, Logs; `/auth/error` hits in client logs | Check callback, logout and origin URLs. |
| Moderation queue | `/admin/pending` on `api.`; the Slack "awaiting review" messages | Review daily; set `write_mode` to `queue` if vandalism rises. |
| CSP reports | Client logs, lines starting `[csp]` (`wrangler tail ... --search "[csp]"`) | Fix the cause before turning on enforcement (S10). |
| 429s | Worker analytics (status 429) | Check the limits in `apps/toiletmap-server/wrangler.jsonc`. |
| 00:17 UTC export | Server Cron Events; log `Dataset export published`; manifest date on `/dataset` | [Dataset export, Monitoring and failures](../../apps/toiletmap-server/docs/operations/dataset-export.md#monitoring-and-failures). |
| Legacy cron | The Vercel project's cron runs (`/api/cron/daily_export`, 00:00) | Keep it until 7 good new exports (S10). |
| 5xx and failed deploys | Cloudflare notifications to Slack (set up in S6) | [incident.md](incident.md). |
| Vercel certificate | The expiry noted above | Rollback is not possible after it lapses. |

After a quiet week, move on to S10 (decommission) in the plan.
