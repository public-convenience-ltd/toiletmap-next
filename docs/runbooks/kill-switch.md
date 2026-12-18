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
| `open` (or no key, or no binding) | Normal rules: signed-in, unblocked users write directly; blocked or unconfirmed accounts are queued; people who are not signed in are refused, or queued when [`contributor_access`](#contributor-access) is `anonymous`. | Write directly. | Works. |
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
replaces dashboard bindings on every merge. Previews have no binding (always `open`, and
`contributor_access` is always `account`); to rehearse there, create a separate namespace,
never production's.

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

## Contributor access

`contributor_access`, a second key in the same namespace, says whether people who are not
signed in may suggest changes. It is independent of `write_mode`, which wins when it is
`read-only`. Rules: [write safety](../write-safety.md#contributing-without-an-account).

| `contributor_access` | Add, edit, report, restore from someone not signed in |
| --- | --- |
| `account` (or no key, no binding, a read error, any other value) | Refused: `401 {error: "sign_in_required"}`. Nothing is queued. The site shows "Want to contribute toilet data?" with a sign-in button in place of the forms. |
| `anonymous` | Queued for a moderator (202), as before accounts were required. |

Verify ("Yes") and feedback stay open to everyone in both. Changes queued before a switch to
`account` stay in `/admin/pending` and can be approved. The queue page says which mode is set.

```bash
# Let people who are not signed in suggest changes again
pnpm exec wrangler kv key put --binding SETTINGS --env production --remote contributor_access anonymous

# Back to the default: an account is needed (deleting the key does the same)
pnpm exec wrangler kv key put --binding SETTINGS --env production --remote contributor_access account

# What is set now (no output, or a missing-key error, means account)
pnpm exec wrangler kv key get --binding SETTINGS --env production --remote contributor_access
```

Each isolate caches it for `CONTRIBUTOR_ACCESS_CACHE_MS`, and the site's worker reuses its
answer for signed-out visitors for `SIGNED_OUT_ANSWER_CACHE_MS`
(`apps/toiletmap-client/src/server/writeAccess.ts`), so allow a minute here too. An unknown
value logs `Unrecognised contributor_access in SETTINGS`; a failed read logs
`Could not read contributor_access from SETTINGS` and counts as `account` until it can be read.

Check it: an anonymous edit answers 401 with `"error":"sign_in_required"` in `account` mode,
and the add page shows the sign-in prompt to a signed-out browser.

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
pnpm exec wrangler kv key put --binding SETTINGS --env development --local contributor_access anonymous
```

The integration tests use an in-memory KV (`test/integration/loos.write-mode.spec.ts`,
`loos.contributor-access.spec.ts`).

## See also

Block the account in the Auth0 dashboard first: its changes are then queued in any mode. To
undo one account's changes: [revert-by-account.md](revert-by-account.md).
