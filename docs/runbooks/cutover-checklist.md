# Runbook: cutover checklist

Owner actions to move www.toiletmap.org.uk from the legacy site to the new client worker.
They need the domain or account access, so they are not done in code. Delete this page once
the cutover is complete.

## Before DNS moves

1. **Dataset export, first run.** On the server's `workers.dev` host, open `/admin/loos` and press
   "Regenerate dataset now" in the "Public dataset" panel, or wait for 00:17 UTC. Check the run logged "Dataset export
   published", and that `latest/manifest.json` has today's `date` and a sensible `rowCount`:

   ```bash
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
3. **Auth0.** Add `https://www.toiletmap.org.uk/auth/callback`, the logout return URL and the
   web origin to the Auth0 application.
4. **CMS sign-in.** Point the GitHub OAuth app's callback at
   `https://www.toiletmap.org.uk/api/cms-oauth/callback` (the legacy `/api/decap-oauth/*` URLs
   redirect there; [cms.md](../../apps/toiletmap-client/docs/cms.md)).
5. **Auth0 branding.** Check the Universal Login background still loads from
   `https://www.toiletmap.org.uk/auth0-bg.png` (served from the client's `public/`).
6. **HTTPS.** Confirm every `toiletmap.org.uk` subdomain serves HTTPS: the client sends HSTS
   with `includeSubDomains`.
7. **Freeze the legacy site.** Put it into read-only mode so it stops writing to the shared
   tables.

## Cutover

8. Point DNS for www and the apex at the client worker. In the Cloudflare zone, redirect the apex
   to www with a 301 that keeps the path and query, and turn on Always Use HTTPS: the worker
   does neither.
9. Deploy the client only with `pnpm run deploy` or the workflow, never a plain build: a
   plain build has no `API` binding and no production `_headers` HSTS.

## After DNS moves

10. Set the repository variable `PRODUCTION_CLIENT_URL` to the real domain, so the smoke check
    uses it (`PRODUCTION_SERVER_URL` too, once the server has its own hostname: step 12).
11. Remove `https://toiletmap-client.gbtoiletmap.workers.dev` from the server's
    `ALLOWED_ORIGINS` in `env.production`. (Wildcards were never allowed: they are ignored.)
    In the same place, set `PUBLIC_SITE_URL` to `https://www.toiletmap.org.uk`, so the admin's
    add and edit links go to the real domain.
12. Once Flutter testing no longer needs it, set `workers_dev: false` in the client's
    `env.production`. Keep it on for the server until the server has its own hostname: its
    `wrangler.jsonc` has no route or custom domain, so `workers.dev` is its only address. When
    it gets one, point these at it before turning `workers_dev` off:
    - `AUTH0_REDIRECT_URI` in the server's `env.production` (and the Auth0 application's
      callback URL). Its origin is also the admin link in cron Slack messages
      (`adminOriginFromEnv`).
    - `PUBLIC_API_URL` in the client's `env.production`.
    - `openApiServers` in `apps/toiletmap-server/src/docs/config.ts`, and `API_BASE_URL` in
      `apps/toiletmap-client/src/utils/developerApi.ts` (the `/developers` page) with it, then
      `pnpm --filter toiletmap-server docs:generate`.
    - The URL in the kill-switch runbook's [check](kill-switch.md#check-it-took-effect).

    The legacy site's map calls the server's `workers.dev` address too, from visitors' browsers
    (`GET /api/loos/geohash/{geohash}?compressed=true`,
    [environments](../architecture.md#environments)). Keep that address and that route until the
    legacy site is off for good, rollback included.
13. Remove the legacy export cron (`0 0 * * *` → `/api/cron/daily_export` in the legacy
    repository's `vercel.json`). Delete the legacy Blob files under `exports/` once they are a
    couple of weeks stale.
14. Remove the "Until the cutover" note from the [kill-switch runbook](kill-switch.md).
15. Watch the `[csp]` log lines and 404s for about a week. The site's CSP is already enforced:
    keep the zone features that inject scripts off, and enforce the CMS policy after a clean
    signed-in session ([client security](../../apps/toiletmap-client/docs/security.md#report-only)).
16. Consider HSTS `preload` only once every subdomain is HTTPS-only for good.
17. **Search engines, on the day of the cutover.**
    - This must print nothing. Any output means the live site is asking to be left out of
      search results:

      ```bash
      for path in / /about /explorer /posts; do
        curl -si "https://www.toiletmap.org.uk$path" | grep -i noindex
      done
      ```
    - Check `https://www.toiletmap.org.uk/robots.txt` has no `Disallow: /` line on its own.
    - In [Google Search Console](https://search.google.com/search-console), verify
      `toiletmap.org.uk` as a domain property (a DNS record), submit
      `https://www.toiletmap.org.uk/sitemap.xml` (the legacy site had none), and inspect the home
      page and one toilet page. Look at the Pages report again after a week or two.

**Rollback**: point DNS back at the legacy site and take it out of read-only. Its export
cron keeps running until step 13.
