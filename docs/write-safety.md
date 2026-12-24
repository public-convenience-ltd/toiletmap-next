# Write safety

Who can change toilet data, what happens to their change, and the limits around it.

Code: `canWriteDirectly` in `apps/toiletmap-server/src/auth/access.ts`, and in
`src/services/loo-write/`: `decideWrite` and the write pipeline in `write-pipeline.ts`, the
write guards in `write-guards.ts`, the daily cap in `daily-cap.ts` and approval in
`approval.ts`. The routes in `src/routes/loos/index.ts` call the pipeline. Paths below are
under `apps/toiletmap-server/`.

## Who writes directly

Loo writes are `POST /api/loos`, `PUT /api/loos/:id`, and `POST /api/loos/:id/report`,
`/restore` and `/verify`. No permission is needed to write. Anyone signed in writes directly
unless Auth0 says they are blocked. Adding, editing, reporting and restoring
[need an account](#an-account-is-needed); anyone may verify, which only records that the
toilet's details are still right (`verifiedAt`).

| Caller | Add, edit, report, restore | Verify |
| --- | --- | --- |
| Signed in, not blocked | Applied (200 or 201) | Applied |
| Signed in, blocked in Auth0 | Queued (202) | Applied, under the queued-write limit |
| Signed in, block status unknown (Management API lookup failed) | Queued | Same as blocked |
| Server cookie session (the admin browser) whose access token fails to verify | Session cleared; then as anonymous, but refused with 401 `session_expired` | Same as anonymous |
| Bearer token that fails to verify (expired, wrong audience) | 401 | 401 |
| Machine-to-machine token with `access:admin` | Applied | Applied |
| Machine-to-machine token without `access:admin` | Queued | Applied, under the queued-write limit |
| Anonymous | 401 `sign_in_required` | Applied, under the queued-write limit |
| Anyone who sent credentials, when Auth0 signing keys cannot be fetched | 503 `sign_in_unavailable` with `Retry-After` | Same as anonymous |

- The `id_token` cookie is never a credential. It only supplies the profile name.
- **Environment.** With `ENVIRONMENT=development` and no Management credentials, nobody counts
  as blocked. In any other environment, missing Management credentials make every block
  status unknown, so every signed-in write is queued. Previews get them only when the
  `PREVIEW_AUTH0_MANAGEMENT_*` GitHub secrets are set ([deployment](deployment.md#previews)).
  The production deploy refuses to run without them.
- **Caches.** A block lookup is reused for `MANAGEMENT_CACHE_TTL_MS`; a failed one for
  `FAILED_LOOKUP_CACHE_TTL_MS`. Both are in `src/auth/auth0-lookups.ts`.
- **Admin-only** (a confirmed `access:admin`, see [auth](auth.md#admin-access)): the fields
  `active` and `removalReason`.
- **For everyone, admins included:** a new loo's id is generated, so a `POST` that sends an
  `id` is a 400 `id_not_allowed`; and `PUT` only changes a toilet that exists, so an unknown
  id is a 404, direct or queued.

The 202 body is `{queued: true, id}`. When the caller could otherwise have written directly
it adds `reason`:

| `reason` | Why |
| --- | --- |
| `large_move` | A non-admin moved a toilet more than `MAX_DIRECT_MOVE_METRES` (`src/common/constants.ts`). |
| `daily_cap` | The account reached its daily cap (below). |
| `queue_mode` | The kill switch is in `queue` mode. |

The site's result screens show the reason (or, without one, only that the account could not be
confirmed) when the visitor had been told the change would go live (`queuedExplanation` in
`apps/toiletmap-client/src/api/writes.ts`). The "awaiting review" notice it keeps for a queued
change is shown only to the account that made it ([client README](../apps/toiletmap-client/README.md#what-the-browser-keeps)).

### Why was my write queued?

1. **Read `reason` in the 202 body**, and look it up in the table above.
2. **No `reason`?** It is one of these:
   - the account is blocked in Auth0 (check the user there; nothing is logged);
   - its block status could not be checked. Search the server's logs for "Failed to check whether
     user is blocked", "Auth0 Management API is not configured outside development" (logged once
     per isolate) or "Failed to initialize Auth0 management client";
   - the token is a machine-to-machine one without `access:admin`.
3. **`daily_cap`, but the account has done little?** The count failed. Search for "Could not count
   the account's recent removals and moves".

The reason is only in that response. It is not stored, so it cannot be looked up later. In `queue`
mode every non-admin gets `queue_mode`, blocked or not: the block is not checked
(`test/unit/loo-write.test.ts`).

### Asking before a save

`GET /api/loos/write-access` (`writeAccess` in `write-pipeline.ts`) says what `decideWrite` would
decide for the caller now:

| `direct` | `reason` | An add, edit, report or restore would be |
| --- | --- | --- |
| `true` | | Applied |
| `false` | (none) | Queued with no reason: a blocked or unconfirmed account, or a machine-to-machine token without `access:admin` |
| `false` | `queue_mode` | Queued |
| `false` | `sign_in_required` | Refused: not signed in, or a cookie session that has just ended |
| `false` | `sign_in_unavailable` | Refused: sign-in cannot be checked just now |
| `false` | `read_only` | Refused: the kill switch is in `read-only` mode |

- `largeMovesDirect` says whether a move of more than `MAX_DIRECT_MOVE_METRES` would be applied
  too: only for a confirmed admin who writes directly.
- The daily cap is left out, so a `true` can still be followed by a `daily_cap` 202.
- The answer is per caller and never cached by the server.

The site asks on every page that starts or describes a change (`loadWriteAccess` in
`apps/toiletmap-client/src/server/writeAccess.ts`), with the visitor's own token. If the server
can't answer, or answers `read_only` or `sign_in_unavailable`, the site goes by the token alone
(`canWriteDirectlyFromToken`) and promises no large move goes live. It does not ask for a visitor
who is not signed in, or whose token has expired: the add, edit and report pages show the sign-in
prompt in place of their forms.

## An account is needed

An add, edit, report or restore from someone not signed in is refused with 401
(`src/services/contributor-access.ts`). Nothing is queued, the queued-write limiter is not
spent and no alert is sent. Read-only still answers 503 first. `/verify` and feedback
(`POST /api/feedback`) never need an account. Changes queued before an account was needed have
no submitter (and an IP, when one was recorded); they are reviewed and approved as any other.

`decideWrite` checks it first (`contributorRefusal` in `write-pipeline.ts`), and
`refuseWithoutAccount` (`src/middleware/contributor-access.ts`) runs the same check on each of
the four routes before the write limiters and before the body is read. The refusal's `error`
code says why:

| `error` | Status | When |
| --- | --- | --- |
| `sign_in_required` | 401 | No credentials. |
| `session_expired` | 401 | A server cookie session whose access token failed to verify (the session cookies are cleared). |
| `sign_in_unavailable` | 503, `Retry-After: SIGN_IN_UNAVAILABLE_RETRY_AFTER_SECONDS` | Credentials sent while Auth0's signing keys could not be fetched. |

A bearer token that fails to verify gets the plain 401 from the auth middleware. Legacy
GraphQL has no mutations, so it has no write path to refuse.

## Order of checks

```mermaid
flowchart TD
  start["POST or PUT under /api/loos"] --> gate{"write_mode<br/>read-only?"}
  gate -- yes --> r503["503 read_only"]
  gate -- no --> account{"Not signed in?<br/>(not /verify)"}
  account -- yes --> r401["401 sign_in_required<br/>(or session_expired,<br/>503 sign_in_unavailable)"]
  account -- no --> limits["Write limiters<br/>(signed in: per user and per IP)"]
  limits --> body["Body limit<br/>(413 over LOO_WRITE_BODY_MAX_BYTES)"]
  body --> valid["validate()<br/>(400)"]
  valid --> guards["id and admin-only fields,<br/>location (400)"]
  guards --> decide{"decideWrite:<br/>direct?"}
  decide -- yes --> held{"Non-admin large move,<br/>or over the daily cap?"}
  held -- no --> write["Write"]
  write --> ok["200 or 201"]
  held -- yes --> qlimit
  decide -- no --> qlimit["Queued-write limiter<br/>(429)"]
  qlimit --> pending["pending_change row"]
  pending --> r202["202 queued"]
```

Not drawn: after `decideWrite`, a `PUT`, report or restore answers 404 for an unknown toilet,
409 for a stale version (or one already removed or restored) and 200 when nothing changed, and
a `PUT`'s 0,0 check runs then, on the diff. A repeated create skips the queued-write limiter.

`/verify` has no body and is never queued. Once the queued-write limiter passes, a non-direct
verify is applied (200).

`optionalAuth`, the CSRF check and the read limiter have already run on `/api/*` (see the
[pipeline](architecture.md#server-request-pipeline)), so the user is known at the gate. The
route runs the steps down to `validate()`; the write pipeline runs the rest, including the
queued-write limiter, which the route supplies. `decideWrite` repeats the account check, so a
write that reached the pipeline another way is refused the same.

## Rate limits on writes

- Signed in: `write` (per user) and `write-ip` (per IP) on every write.
- Queued writes: `RATE_LIMIT_ANON_WRITE`, keyed by user. It is spent only when a change is
  actually queued. Non-direct verifies use it too, anonymous ones keyed by IP.

Numbers and namespaces: [rate limiting](../apps/toiletmap-server/docs/operations/rate-limiting.md).

## Write guards

Writes are refused with 400 and one of these `error` codes
(`src/services/loo-write/write-guards.ts`). All but `id_not_allowed` apply to non-admins only.

| Code | When |
| --- | --- |
| `id_not_allowed` | A `POST` sends an `id`, from any caller. |
| `admin_only_fields` | The body sets `active` or `removalReason`. Use `report` and `restore`. |
| `location_required` | A `PUT` sends `location: null`. |
| `location_invalid` | A new or changed location at exactly 0,0. |

A new toilet needs a `location` (`newLooSchema` in `src/routes/loos/schemas.ts`), whoever sends
it: a `POST` without one (or with `null`) is a 400 validation error with no `error` code, before
anything is queued or written.

Every loo id in a path, query or body must match `LOO_ID_PATTERN`; upper case is lower-cased.

## A new toilet sent twice

A `POST` that repeats one the same caller made in the last `REPEAT_CREATE_WINDOW_MINUTES`
(`src/services/loo/writes.ts`) gets the first one's answer, so saving the form again after a
lost answer adds nothing. Written directly, a repeat comes from the same account, at the same
place, with every field equal as an edit compares them (`matchesCreate` in
`src/services/loo/diff.ts`): it returns the toilet already added, 201. Two different toilets
at one spot differ in some field and are both kept. Queued, a repeat is the same body from the
same account (Auth0 sub) still pending: it returns that change's id, 202, without spending the
queued-write limit.

## Edits and conflicts

An edit sends only the fields the user changed, with `baseUpdatedAt`, the `updatedAt` the form
loaded (`buildLooPatch` in `apps/toiletmap-client/src/components/LooForm/payload.ts`). Report
and restore accept it too. If the toilet has changed since, the answer is 409 `conflict` with
`current`, and nothing is written or queued. The form then names the fields both people
changed and offers "Load latest and keep my changes", which re-bases the form on `current`.
Unsaved forms are kept in sessionStorage with the version they started from (`draft.ts`
beside it), so an edit survives a reload or a sign-in; a restored draft never overwrites a
newer value without asking. A queued edit stores its base in
`pending_change.base_updated_at`. Approval writes only the stored fields that still differ
from the toilet as it is then, and the card warns when the base is stale
([moderation](#moderation)).

Several queued edits to one toilet stay separate pending changes, each against the toilet as
it was when sent ([moderation](#moderation)). The edit form says when the visitor already has one
waiting, and that it shows the toilet without it.

## Daily cap

`ACCOUNT_DAILY_CAP` limits one account's direct removals, restores and moves, counted together,
in any `DAILY_CAP_WINDOW_HOURS` hours (`src/services/loo-write/daily-cap.ts`; default
`DEFAULT_ACCOUNT_DAILY_CAP`, set per environment in `wrangler.jsonc`). Past it, the change is queued with `reason: "daily_cap"`. Confirmed admins
are exempt.

The count comes from the audit history by Auth0 sub, so it holds across isolates. The count
and the write run in one transaction under a per-account advisory lock (`writeUnderDailyCap`).
If the count cannot be read, the change is queued.

## Kill switch

`write_mode` in the `SETTINGS` KV namespace (`src/services/write-mode.ts`):

- `open` (or no key, or no binding): the rules above.
- `queue`: every non-admin write except verify is queued with `reason: "queue_mode"`.
- `read-only`: every loo write is a 503 with `Retry-After`, admins included. Approve and
  reject in the moderation queue are refused too.
- Any other value: `read-only` (logged).

Reads, feedback and other admin actions are never affected. How to change it:
[kill-switch runbook](runbooks/kill-switch.md).

## Moderation

Moderators review queued changes at `/admin/pending`, oldest first. **Approve** applies a change
as its submitter; **Reject** closes it. Changes to one toilet are shown together as one block.

Code: `src/admin/pages/pending/` (the page), `src/services/loo-write/approval.ts` (approving) and
`src/services/pending-change/` (the queue).

### What a card shows

- **The change**: only the fields it would alter, each with the value now and the value proposed.
  A new toilet lists all it sets, and the toilets already on the map within
  `REVIEW_NEARBY_RADIUS_METRES`, which may be the same one. A move says how far and which way,
  and whether that is over `MAX_DIRECT_MOVE_METRES` (both in `src/common/constants.ts`).
- **Who sent it**: the contributor name, or "Not signed in" for an
  [older change with no account](#an-account-is-needed). Never their IP or Auth0 sub.
- **What changed since**: when the toilet was saved after the change was sent, the fields that
  differ from the toilet as it was then, marking those the change also sets. If the audit trail
  has no copy of that version, the card only warns.

The card does not say why the change was queued, because that
[is not stored](#why-was-my-write-queued).

### Several changes to one toilet

They appear as one block, where the oldest of them sits in the queue. They are not merged: each
keeps its number (in the order sent), its sender and its own Reject. Under the list, each field
shows the value now and every value proposed for it. Where two or more edits set a field, the
moderator picks one of their values or keeps the field as it is. The latest is picked to start with.

A block may say that two changes share a sender, by position only and never with the IP or sub
that shows it: "Same account", or only "Possibly the same sender" when neither was signed in and
they came from one IP, because people on one network share an address.

### Choosing fields

A moderator can take some fields of an edit and leave the rest. The boxes start ticked, so
approving a single card as it is applies the whole edit.

| | Some fields ticked | Nothing ticked |
| --- | --- | --- |
| **Single card**, "Approve" | The ticked fields are applied and the edit is closed as approved. The rest are dropped. | Nothing happens. The edit stays pending. |
| **Block**, "Approve selected" | Each edit with a ticked field is approved with those fields, oldest first, as its own submitter. Edits with none are **rejected**. | **Every edit listed in the fields is rejected.** The toilet is not written. |

Removals, restores, new toilets and edits that already match the toilet have no boxes. Each keeps
its own Approve, applies whole, and is not touched by "Approve selected".

### All or nothing

An approval is one transaction, tied to the version of the toilet the moderator saw
(`reviewedUpdatedAt`). Nothing is applied or rejected, and every change stays pending, if:

- the toilet has changed since the page was shown;
- one of the changes was already reviewed, or cannot be read;
- a removal says the toilet is a duplicate of one that is no longer on the map;
- the choice does not fit: a field the edit does not set, a change that is not an edit of this
  toilet, or a chosen edit the form did not list.

Approving a change whose toilet no longer exists rejects it. The choice of fields is not stored:
the audit trail records what was written.

### Changes that cannot be read

A stored change is read with today's schemas (`src/services/pending-change/payloads.ts`). One they
refuse is shown as unreadable and cannot be approved, alone or in a block. It stays in the queue
until a moderator rejects it or the reader is fixed. An old new-toilet change with no location is
one of these: reject it.

## Attribution

- A direct write stores the writer's Auth0 sub in `toilets.updated_by_sub` (see
  [data model](architecture.md#data-model)) and adds their contributor name to
  `toilets.contributors`.
- A queued change keeps the submitter in `pending_change.submitted_by` and `submitter_sub`.
  Approval credits the submitter, not the moderator.
- `GET /api/contributions` (`ContributionsService`, `src/services/contributions.service.ts`)
  shows a signed-in account only its own changes, for the site's private `/contributions`
  page: its `pending` changes by `submitter_sub`, and its audit rows by `updated_by_sub`, each
  as one kind (`audit-predicates.ts`). A rejected change is in neither, and nothing says it
  existed. Writes from before `updated_by_sub` existed are not listed.
- The contributor name comes from `extractContributor` (`src/auth/contributor.ts`): the
  `nickname` inside the claim named by `AUTH0_PROFILE_KEY`, else `nickname`, `name`, then
  `sub`. A change with no submitter is credited as `Anonymous` (`ANONYMOUS_CONTRIBUTOR`) when
  approved.

## Alerts

With the optional secret `MODERATION_SLACK_WEBHOOK` set, the server posts to Slack
(`src/services/moderation-alert.ts`):

| Alert | Sent when | Says |
| --- | --- | --- |
| Queue | A change is queued | How many changes of each kind are waiting and how long the oldest has waited |
| Feedback | Feedback is sent | How many messages arrived in the last `FEEDBACK_ALERT_WINDOW_HOURS` hours |
| Removal | A toilet is removed directly | How many toilets were removed in the last `REMOVAL_ALERT_WINDOW_HOURS` hours, and the latest one |
| ⚠️ Daily cap | An account reaches `ACCOUNT_DAILY_CAP` and its change is queued | The cap and the toilet |
| ⚠️ Account changes | An account that is not an admin makes `ACCOUNT_CHANGES_ALERT_FROM` direct changes in `ACCOUNT_CHANGES_WINDOW_HOURS` hours, and at each later step | How many, and the latest toilet, whose history in the admin shows who made them |
| ⚠️ Export | The scheduled [dataset export](../apps/toiletmap-server/docs/operations/dataset-export.md) fails or refuses to publish | Why, with the toilet counts a refused run compared |
| Daily summary | The daily cron runs, unless nothing happened and nothing is waiting | What is waiting for review, feedback, the Overview's activity counts for the last `DAILY_ACTIVITY_HOURS` hours, and the export's result |

⚠️ marks the ones someone should look at the same day. Every message has one layout
(`slackMessage`): what happened on the first line, links to act on it on the second.

The queue, feedback and removal alerts post when their count reaches a step
(`isModerationAlertThreshold`) and otherwise at most once per worker isolate every
`MODERATION_ALERT_INTERVAL_MS`. The daily-cap alert posts once per account in that time, and the
account-changes alert once per account at each step; it only tells people, and queues nothing.

Messages hold counts and links to the admin and the runbooks only, never names, emails, IPs, subs,
removal reasons or anything a person typed.

## Tests

`test/integration/loos.trust.spec.ts`, `loos.write-guards.spec.ts`, `loos.daily-cap.spec.ts`,
`loos.write-mode.spec.ts`, `loos.write-access.spec.ts`, `loos.contributor-access.spec.ts`,
`write-attribution.spec.ts` and the `pending-change.*` specs. Specs that need a queued change
send it as `queuedBearer()` (`test/integration/utils/session.ts`) or a blocked user, or seed one
with no submitter as an older change.
`test/unit/write-routes.test.ts` lists every route of the app that is not a GET, so a new one
fails until it is reviewed against this page.
Tests set the daily cap very high (`test/integration/utils/env.ts`) and fake KV with
`test/integration/utils/kv-fake.ts`.
