# Service dashboard

What a dashboard for the two workers should show, and the query behind each chart. It is not
built yet (audit row M1). It lives in the Cloudflare account, not in this repository, so this
file is what it is rebuilt from: change a chart there, change it here.

Build it as a [custom dashboard](https://developers.cloudflare.com/analytics/custom-dashboards/)
(Analytics, then Dashboards) from the "Workers Observability — Logs" dataset, or chart the same
queries in each worker's Logs tab (the
[Query Builder](https://developers.cloudflare.com/workers/observability/query-builder/)). Both
read what the workers already log ([monitoring](monitoring.md#logs)), so the dashboard needs no
code and holds nothing about a person.

## Check first

1. **Fields.** The server logs one JSON string per line: `level`, `message`, `service`
   (`toiletmap-api`) and a `context` object (`src/utils/logger.ts`). Open any line in Workers
   Logs and see whether `message` and `context.status` are fields you can filter and group by.
   Cloudflare's docs promise that for a logged object, and do not say it for a JSON string. If
   they are not fields, the charts below still work as text matches on the message (count
   only, no grouping), and the fix is for the logger to pass the object to `console.log`.
2. **Status and path come from our own lines.** Cloudflare's invocation logs are off
   (`invocation_logs: false`), so its own request fields, such as
   `$workers.event.response.status`, are not there. Use "Request completed".
3. **Seven days.** Workers Logs keeps seven days (Cloudflare's Observability pricing page), so
   no chart can look further back. Legacy GraphQL has a three-month counter
   (`LEGACY_GRAPHQL_USAGE`,
   [server README](../../README.md#legacy-graphql-compatibility-endpoint)); audit row A7 asks
   for the same for REST.

Never chart by client IP, user agent or country from Cloudflare's HTTP datasets: that is
per-person data, which the logs leave out on purpose.

## Charts

Each chart is a count of log lines over time unless it says otherwise. "By" is the group-by
field. Filter every server chart to the script `toiletmap-server`, and every site chart to
`toiletmap-client`.

### Is it up

| Chart | Line (`message`) | By, or measure |
| --- | --- | --- |
| Requests | `Request completed` | by `context.status` |
| Duration | `Request completed` | P50, P95 and P99 of `context.duration` (milliseconds) |
| Server errors | `Unhandled error` | by `context.error.name` |
| Requests that threw | `Request failed` | should be zero |
| Platform failures | the worker's own Metrics tab, or the "Workers analytics" dataset | errors, CPU time and wall time; an invocation that hits the CPU limit or is cancelled never reaches our logger |

`/health*` is not logged, so it is in none of these. Group by `context.path` only with a
filter: paths hold toilet ids, so there are too many values to chart.

### Is something limiting or refusing people

| Chart | Line | By |
| --- | --- | --- |
| Rate limited | `Rate limit exceeded` | by `context.rateLimiter` |
| Limiter not working | `Rate limiter binding not found`, `Rate limiting error` | should be zero: the limiter fails open |
| Writes queued because Auth0 failed | `Failed to check whether user is blocked; queueing their change`, `Could not count the account's recent removals and moves; queueing` | should be zero |
| Sign-in trouble | `Auth0 signing keys unavailable; treating the request as anonymous`, `Auth0 access token verification failed`, `Auth0 token exchange failed` | one series each |
| Kill switch unreadable | `Could not read write_mode from SETTINGS`, `Unrecognised write_mode in SETTINGS; treating it as read-only` | should be zero |
| Place search | `Nominatim budget used up`, `Geocoding failed` | one series each |

### Background work

| Chart | Line | By |
| --- | --- | --- |
| Dataset export | `Dataset export published` (once a day), `Dataset export failed`, `Dataset export refused`, `Dataset export skipped` | `skipped` by `context.reason` |
| Retention | `Retention finished`, `Retention failed` | one series each |
| Slack | `Slack alert failed`, `Slack alert skipped` | by `context.alert` |
| Queued changes nobody can read | `Left a queued change pending: its payload could not be read` | should be zero |
| Feedback | `Storing feedback failed` | should be zero |

### Legacy GraphQL

| Chart | Line | By |
| --- | --- | --- |
| Requests | `Legacy GraphQL request` | by `context.status` |
| Who still calls it | `Legacy GraphQL request` | by `context.origin`, and by `context.queryHash` |

### The site (`toiletmap-client`)

The site's worker logs plain text, so these are text matches (starts with, or includes).

| Chart | Line starts with | Means |
| --- | --- | --- |
| API unreachable | `API proxy upstream request failed` | the site could not reach the server |
| Toilet pages failing | `Failed to load loo` | a toilet, edit or remove page could not load its toilet |
| CSP reports | `[csp]` | see [client security](../../../toiletmap-client/docs/security.md#report-only) |
| Other pages | `Sitemap: could not list toilets`, `Explorer: loading`, `Sending feedback failed` | one series each |
| CMS sign-in | `[cms-oauth]` | rate limiting and failures on the CMS's OAuth flow |

## Not covered

- Nothing checks the site from outside. Cloudflare's Health Checks need a paid zone plan; the
  deploy's smoke check runs only at deploy time.
- Alerts stay in Slack ([write safety](../../../../docs/write-safety.md#alerts)). Cloudflare can
  alert on a query (Monitors, in beta); it is not set up.
- The map's own health (pending changes, feedback, areas needing attention) is the admin
  Overview at `/admin`, not this dashboard.
