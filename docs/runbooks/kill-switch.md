# Runbook: the write kill switch (`write_mode`)

Stops or holds every loo change made **through this API** (the website and admins) within
about a minute, without a deploy. Use it when an account or a script damages the map
faster than moderators can undo it. Also use it in a database incident, or to freeze the data
for a migration.

Code: `apps/toiletmap-server/src/services/write-mode.ts` (the setting) and
`src/middleware/write-mode.ts` (where it is enforced). Rules: [write safety](../write-safety.md#kill-switch).

## Modes

| `write_mode` | Loo writes (add, edit, report, restore, verify) | Admins | Moderation queue (`/admin/pending`) |
| --- | --- | --- | --- |
| `open` (or no key, or no binding) | Normal rules: signed-in, unblocked users write directly; blocked or unconfirmed accounts are queued; people who are not signed in may only verify. | Write directly. | Works. |
| `queue` | **Every** non-admin write is queued: `202 {queued: true, id, reason: "queue_mode"}`. Verify still applies, under the queued-write limit. | Write directly. | Works: approve what is good. |
| `read-only` | **Every** write is refused: `503 {error: "read_only"}` with `Retry-After`. Nothing is written or queued. | Refused too. | Approve and reject are refused; the page says so and disables them. |

- Reads (the map, API GETs, legacy GraphQL, the dataset export) are never affected.
- `POST /api/feedback` stays open, and so do other admin actions such as feedback deletion
  and regenerating the dataset export.
- To remove someone's `access:admin` during an incident, delete it in the Auth0 dashboard
  (User Management → Users → the user → Permissions, or the Roles tab if it comes from a
  role), or block the user there. Either takes effect within `MANAGEMENT_CACHE_TTL_MS`
  (60 seconds).
- The website shows "Editing is paused" on the forms and actions when the server answers
  `read_only`, keeping what was typed. In `queue` mode a signed-in visitor's forms say before
  saving that moderators are checking every change (`GET /api/loos/write-access`).
- Spellings: `open`, `queue`, `read-only` (also `readonly`, `read_only`), any case. **Any other
  value counts as `read-only`** and is logged as an error, so a typo never reopens writes. An
  empty value or a deleted key is `open`.
- The switch only holds writes that reach this worker. Direct SQL (the Supabase editor, psql,
  the other runbooks) is not stopped.
- **Until the cutover:** the legacy Next.js site at www.toiletmap.org.uk writes to the same
  tables as `toiletmap_web` and never reads `write_mode`. To freeze the data, stop writes
  there with its own controls too. Do **not** revoke grants from `toiletmap_web`: this worker
  uses that role as well. Then check no new audit rows arrive:
  `SELECT max(ts) FROM audit.record_version WHERE table_name = 'toilets'`. (Remove this note
  at cutover; see the [cutover checklist](cutover-checklist.md).)

## The namespace

Production binds the KV namespace `toiletmap-server-settings` as `SETTINGS` in `env.production`
of `apps/toiletmap-server/wrangler.jsonc`. Keep the binding in the file: `wrangler deploy`
replaces dashboard bindings on every merge. Previews have no binding (always `open`); to
rehearse there, create a separate namespace, never production's.

## Change the mode (production)

Run from `apps/toiletmap-server` with a Cloudflare login (`pnpm exec wrangler login`) that can
edit Workers KV. `--remote` matters: without it Wrangler writes to the local store.

```bash
# Hold every non-admin change for review
pnpm exec wrangler kv key put --binding SETTINGS --env production --remote write_mode queue

# Stop all changes made through this API
pnpm exec wrangler kv key put --binding SETTINGS --env production --remote write_mode read-only

# Back to normal
pnpm exec wrangler kv key put --binding SETTINGS --env production --remote write_mode open

# What is set now (no output, or a missing-key error, means open)
pnpm exec wrangler kv key get --binding SETTINGS --env production --remote write_mode
```

The Cloudflare dashboard works too: Storage & Databases, KV, `toiletmap-server-settings`, key
`write_mode`.

**How fast:** each isolate caches the value for `WRITE_MODE_CACHE_MS`, and KV can serve a
cached value for up to about 60 seconds after a write, so allow a minute. If KV cannot be read,
an isolate keeps the last value it read (or `open`) and logs
`Could not read write_mode from SETTINGS`.

## Check it took effect

```bash
# read-only: expect HTTP 503 and {"error":"read_only",...}
curl -s -o /dev/stderr -w '%{http_code}\n' -X POST \
  https://toiletmap-server.gbtoiletmap.workers.dev/api/loos/000000000000000000000000/verify

# open: the same request answers 404 (no such toilet), not 503
```

The request is anonymous, so in `open` mode a second try within a minute gets 429 (the
queued-write limit). In `queue` mode, an edit from a normal account answers 202 with
`"reason":"queue_mode"`. Also watch `/admin/pending` and the worker logs.

## It survives deploys

The value lives in KV, not in a var or secret, so deploys leave it alone. After a deploy while
in `read-only`, re-run the check: it must still answer 503. Two things reset it: deleting the
key, and removing the `kv_namespaces` entry from `env.production` (no binding means `open`).
Never remove that entry during an incident.

## Local development and tests

`pnpm dev:server` binds a local `SETTINGS` store (`env.development`):

```bash
pnpm exec wrangler kv key put --binding SETTINGS --env development --local write_mode read-only
pnpm exec wrangler kv key delete --binding SETTINGS --env development --local write_mode
```

The integration tests use an in-memory KV (`test/integration/loos.write-mode.spec.ts`).

## See also

Block the account in the Auth0 dashboard first: its changes are then queued in `open` and
`queue` mode (`read-only` refuses them). To undo one account's changes:
[revert-by-account.md](revert-by-account.md).
