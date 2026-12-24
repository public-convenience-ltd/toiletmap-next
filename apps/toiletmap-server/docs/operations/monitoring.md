# Monitoring

## Health checks

| Route | Answers |
| --- | --- |
| `GET /health/live` | Always 200 while the worker runs. No database call. |
| `GET /health/ready` | 200 `ok`, or 503 `degraded` when the database check fails. `Cache-Control: no-store`. |
| `GET /` | `status` from the same database check. No auth; `Cache-Control: no-store`. |

The database check is cached per isolate (`READINESS_CACHE_MS`, and a shorter
`READINESS_FAILURE_CACHE_MS` after a failure; `src/services/health/readiness.ts`). Its error
message is sanitised outside development. The production deploy's smoke check calls
`/health/ready`.

## Logs

Both workers have Workers Logs on (`observability` in each `wrangler.jsonc`). Cloudflare's
invocation logs are off (`invocation_logs: false`), because they record each request's full
URL, query string included. So the logs hold only what the workers write themselves. Read
them in the Cloudflare dashboard (the worker, then Logs), or stream them:

```bash
pnpm exec wrangler tail toiletmap-server --env production
```

The logger is `src/utils/logger.ts`:

- Every line is JSON (`{level, message, timestamp, service, context}`) in production and
  preview, and `[time] LEVEL: message {context}` in development (`configureLogger`, from
  `ENVIRONMENT`). The one exception is the token verifier in `packages/auth`: it writes its
  own `console.warn` when a JWKS refetch fails.
- Each request logs "Incoming request" and "Request completed" with a `requestId`, method,
  path, status, duration and `signedIn`. Never the query string. `/health*` is not logged.
- Logs never identify a person: no IP, user agent, email, sub, contributor name or search
  term. The logger drops the keys in `PERSONAL_DATA_KEYS` as a backstop.
- A caught error is under `error`, reduced by `errorForLog`: a database error to its name,
  Prisma code and Postgres code (`sqlState`, which tells one `P2039` from another), a Zod
  error to its issue paths and codes, and an error whose message may quote a token, a
  response body or a secret to its name. Others keep their message and stack.

Lines worth searching for:

| Message | Means |
| --- | --- |
| "Unhandled error" | A 500. Has method, path and the error. |
| "Rate limit exceeded" | A 429, with the limiter name. |
| "Rate limiter binding not found" | A limiter is unbound, so it fails open. |
| "Rate limiting error" | A limiter call failed, so that request was let through. Has the limiter name. |
| "Auth0 Management API is not configured outside development" | Missing Management secrets: every signed-in write is queued and admin access is denied. |
| "Failed to check whether user is blocked" | An Auth0 lookup failed; that user's writes are queued. |
| "Could not read write_mode from SETTINGS" | KV is unreadable; the last known mode is used. |
| "Unrecognised write_mode in SETTINGS" | Someone set a value that is not a mode, so every toilet write is refused as `read-only`. Has the value. See the [kill switch](../../../../docs/runbooks/kill-switch.md). |
| "Could not count the account's recent removals and moves" | The daily cap could not be checked, so a removal, restore or move was queued with `reason: "daily_cap"`. |
| "Auth0 signing keys unavailable; treating the request as anonymous" | Auth0's JWKS could not be fetched: signed-in callers' adds, edits, reports and restores get 503 `sign_in_unavailable`, and their verifies count as anonymous. |
| "Auth0 token exchange failed" | A sign-in to `/admin` failed: Auth0 refused the code. Has the HTTP status and Auth0's error code. |
| "Storing feedback failed" | A feedback message was not saved, and its sender got a 500. |
| "Blocked a cookie-authenticated request from another origin" | A CSRF 403. |
| "SITE_PROXY_SECRET is not set: place search answers any caller" | Once per isolate in a public environment: `/api/geocode` answers callers other than the site. |
| "Nominatim budget used up" | The shared Nominatim budget is spent: place searches that need Nominatim answer 503 `geocoder_busy`. |
| "Geocoding failed" | postcodes.io or Nominatim failed, so a place search got 502 `geocoder_unavailable`. |
| "Database health check failed on root endpoint" | `GET /` was called while the database check was failing. Has the error, which `/health/ready` does not log. |
| "Admin access denied: user is blocked or their block status is unknown" | Someone with `access:admin` was refused `/admin`. `blocked` is `true` when Auth0 says so, or `null` when it could not be asked. |
| "Turnstile secret rejected by siteverify" | `TURNSTILE_SECRET_KEY` is wrong, so all feedback is refused with 503 `turnstile_unavailable`. |
| "Retention failed" | The cron's retention step failed, so old IPs were not cleared. The cron run shows as failed. |
| "Dataset export refused" / "Dataset export failed" | See [dataset export](dataset-export.md#monitoring-and-failures). |
| "Slack alert failed" / "Slack alert skipped" | A Slack message was not delivered, or not sent because building it failed (a count query, say). Has the alert and the HTTP status or error name. See [alerts](../../../../docs/write-safety.md#alerts). |
| "Legacy GraphQL request" | One per GraphQL call, with the operation name. |
| "Left a queued change pending: its payload could not be read" / "Rejected a queued change whose payload could not be read" | An approve or reject of a change the current schema refuses. Has the change id, type and the failing field paths and Zod codes. |

The client worker (`toiletmap-client`, its own logs) writes "API proxy upstream request failed"
when it cannot reach the server; the visitor gets a 502. It logs CSP reports as `[csp] ...` lines
([client security](../../../toiletmap-client/docs/security.md#report-only)).

## Incidents

Nothing alerts anyone to an outage: Slack carries moderation and dataset-export messages only.

First checks:

1. Open the site, and ask the server whether it can reach the database:

   ```bash
   curl -s https://toiletmap-server.gbtoiletmap.workers.dev/health/ready
   ```

   If the database check fails, `curl` the same host's `/`. That logs "Database health check
   failed on root endpoint" with the error.
2. Workers Logs for "Unhandled error" and the lines above.
3. Many database errors at once with Prisma code `P2039` and `sqlState` `XX000`: Supabase's
   connection pooler refused a connection, because its session pool was full. Look for
   `EMAXCONNSESSION` in the project's Supavisor logs (Supabase dashboard, Logs). Then compare the
   connection limit of the Hyperdrive config (Cloudflare; 10 on 2026-12-22) with the pool size
   (Supabase, Database settings; 15 on 2026-12-22). The limit must stay
   [below the pool size](../../../../docs/architecture.md#database-connection).
4. If a deploy just ran, [roll back](../../../../docs/deployment.md#rolling-back).
5. If Auth0 is down, reads go on, signed-in writes are queued (or refused with 503
   `sign_in_unavailable` once its signing keys can't be fetched) and `/admin` closes after
   `PERMISSION_GRACE_MS` ([admin access](../../../../docs/auth.md#admin-access)).
6. If bad data is arriving, use the [kill switch](../../../../docs/runbooks/kill-switch.md),
   then [revert one account](../../../../docs/runbooks/revert-by-account.md).

The other runbook is [erase a contributor](../../../../docs/runbooks/erase-contributor.md).
