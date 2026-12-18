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
unless Auth0 says they are blocked. Whether someone who is not signed in may add, edit, report
or restore depends on [`contributor_access`](#contributing-without-an-account): by default they
may not. Anyone may verify.

| Caller | Add, edit, report, restore | Verify |
| --- | --- | --- |
| Signed in, not blocked | Applied (200 or 201) | Applied |
| Signed in, blocked in Auth0 | Queued (202) | Applied, under the queued-write limit |
| Signed in, block status unknown (Management API lookup failed) | Queued | Same as blocked |
| Server cookie session (the admin browser) whose access token fails to verify | Session cleared; then as anonymous, but refused with 401 `session_expired` | Same as anonymous |
| Bearer token that fails to verify (expired, wrong audience) | 401 | 401 |
| Machine-to-machine token with `access:admin` | Applied | Applied |
| Machine-to-machine token without `access:admin` | Queued | Applied, under the queued-write limit |
| Anonymous | 401 `sign_in_required`; queued when `contributor_access` is `anonymous` | Applied, under the queued-write limit |
| Anyone who sent credentials, when Auth0 signing keys cannot be fetched | 503 `sign_in_unavailable` with `Retry-After`; as anonymous when `contributor_access` is `anonymous` | Same as anonymous |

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

`GET /api/loos/write-access` (`writeAccess` in `write-pipeline.ts`) answers what
`decideWrite` would decide for the caller now, asked as a write asks it: `{direct: true}`,
`{direct: false}` (queued: anonymous while `contributor_access` is `anonymous`, blocked or
unknown, with no reason, as for a 202), `{direct: false, reason: "queue_mode"}`,
`{direct: false, reason: "sign_in_required"}` (an add, edit, report or restore would be refused
for want of an account; a cookie session that has just ended answers this too),
`{direct: false, reason: "sign_in_unavailable"}` (signing-in can't be checked just now), or in
read-only mode `{direct: false, reason: "read_only"}`. `largeMovesDirect` says whether a move of
more than `MAX_DIRECT_MOVE_METRES` would be applied too: `direct` and a confirmed admin, the
same `admin` that `updateLoo` reads before queueing a `large_move`. It leaves out the daily
cap. It is per caller and never cached by the server. The site asks it on every page that
starts or describes a change (`loadWriteAccess` in
`apps/toiletmap-client/src/server/writeAccess.ts`). For a signed-in visitor whose token is
unexpired, it asks with that token, so what it promises before a save is the server's answer;
if the server can't answer, or answers `read_only` or `sign_in_unavailable`, it goes by the
access token alone (`canWriteDirectlyFromToken`), and promises no large move goes live. For
anyone else it asks with no token and reuses the answer for `SIGNED_OUT_ANSWER_CACHE_MS`; only
`{direct: false}` or `queue_mode` opens the add, edit and report forms, and anything else
(including no answer) shows the sign-in prompt in their place.

## Contributing without an account

`contributor_access` in the `SETTINGS` KV namespace, beside `write_mode`, and read the same way
(`src/services/contributor-access.ts`, cached per isolate for `CONTRIBUTOR_ACCESS_CACHE_MS`):

- `account`: an add, edit, report or restore from someone not signed in is refused with 401.
  Nothing is queued, the queued-write limiter is not spent and no alert is sent.
- `anonymous`: it is queued for a moderator, as the table above says (202).
- No key, no binding, a read error or any other value: `account`. An unknown value and a read
  error are logged, without the caller.

It is independent of `write_mode`: read-only still answers 503 first, and queue mode still
queues signed-in writes. `/verify` is open to everyone in both modes. Changes queued while
anonymous changes were allowed stay in the queue and can be approved as before. Feedback
(`POST /api/feedback`) never needs an account. How to change it:
[kill-switch runbook](runbooks/kill-switch.md#contributor-access).

`decideWrite` checks it first (`contributorRefusal` in `write-pipeline.ts`), and
`refuseWithoutAccount` (`src/middleware/contributor-access.ts`) runs the same check on each of
the four routes before the write limiters and before the body is read. The refusal's `error`
code says why:

| `error` | Status | When |
| --- | --- | --- |
| `sign_in_required` | 401 | No credentials. |
| `session_expired` | 401 | A server cookie session whose access token failed to verify (the session cookies are cleared). |
| `sign_in_unavailable` | 503, `Retry-After: SIGN_IN_UNAVAILABLE_RETRY_AFTER_SECONDS` | Credentials sent while Auth0's signing keys could not be fetched. |

A bearer token that fails to verify still gets the plain 401 from the auth middleware, as
before. Legacy GraphQL has no mutations, so it has no write path to refuse.

## Order of checks

```mermaid
flowchart TD
  start["POST or PUT under /api/loos"] --> gate{"write_mode<br/>read-only?"}
  gate -- yes --> r503["503 read_only"]
  gate -- no --> account{"Not signed in, and<br/>contributor_access is account?<br/>(not /verify)"}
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
- Queued writes: `RATE_LIMIT_ANON_WRITE`, keyed by IP when anonymous and by user when signed
  in. It is spent only when a change is actually queued. Non-direct verifies use it too, and
  so do anonymous verifies while `contributor_access` is `account`.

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
same submitter (Auth0 sub, or IP when anonymous) still pending: it returns that change's id,
202, without spending the queued-write limit.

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
[kill-switch runbook](runbooks/kill-switch.md). `contributor_access` sits beside it
([above](#contributing-without-an-account)).

## Moderation

Queued changes are reviewed at `/admin/pending`, oldest first: approve applies the change,
reject closes it. Each card shows only what would change. A move says how far and which way
it goes, and when that is more than `MAX_DIRECT_MOVE_METRES`; a new toilet lists the toilets
already on the map within `REVIEW_NEARBY_RADIUS_METRES` (`src/common/constants.ts`); both link
to the spot on the site's map when `PUBLIC_SITE_URL` is set. Under "Show on a map", collapsed,
are OpenStreetMap embeds like the toilet page's: for a move, where it is now and where it would
go, side by side with the same bounds; for a new toilet, where it would be. Why a change was
queued is not stored, so the card does not say. When the toilet was saved after the change was
sent, the card names the fields that differ from the toilet as it was then (its audit
snapshot), marking those the change also sets, or only warns when the audit trail has no
snapshot of that version. Approval is bound to the version the moderator saw
(`reviewedUpdatedAt`): if the toilet changes in between, nothing is applied. A stored change
is read with the current schemas
(`src/services/pending-change/payloads.ts`); one they refuse is shown as unreadable and cannot
be approved, so it stays in the queue until it is rejected or the reader is fixed. A new toilet queued without a location is one of these; its card says to reject
it. The page shows the submitter's contributor name or "Not signed in", never
their IP or Auth0 sub. Approve and reject are refused while `write_mode` is `read-only`.
Changes to one toilet are not merged: where two set the same field, the one approved last is
kept. So every change waiting for one toilet is shown as one block, where the oldest of them
sits in the queue and in the order they were sent (the page size counts blocks;
`listForReview`). A block first lists its changes, one row each: its number, kind, when it was
sent and by whom, whether an earlier change may share the sender ("same account", or, when
neither was signed in and they came from one IP, only "possibly the same sender", as people
on one network share an address: a position only, never the value), what changed on the
toilet since, and its own Reject. Removals, restores, new toilets and edits whose every field
already matches the toilet keep their own Approve and are approved whole. A card and a block
then show an edit the same way: each field it would change, with the value now and under it
the proposed value, or in a block one line per edit that sets the field ("Change 2"); where
those differ the field says so once ("Changes 1 and 2 differ").

An edit's fields can be approved one by one (`approveChosenFields`,
`src/services/loo-write/approval.ts`, from `POST /admin/pending/approve-fields`). Each field
of an edit has a box, ticked by default, so approving with every box ticked is the same as
approving the whole change. In a block, a field two or more edits set is a choice between them
or keeping it as it is, and Approve selected applies each edit's chosen fields oldest first,
each as its own submitter, in one transaction that locks the toilet's row before it checks the
version. A block's form also lists every edit in its fields, and Approve selected decides each
of them: an edit with some fields applied is closed as approved and the rest of it is dropped,
and one with none chosen is rejected as its own Reject would reject it, as the line beside the
button says. With nothing ticked, every listed edit is rejected and the toilet is not written.
A single card lists nothing, so its edit with nothing ticked stays pending. If the toilet
changed since the page was shown, a change was already reviewed or cannot be read, or the
choice does not fit (a field the change does not set, a listed change that is not an edit of
this toilet, or a chosen change the form did not list), nothing is applied or rejected.
Nothing new is stored: the audit trail holds what was written.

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
  `sub`. An anonymous change has no name; when approved it is credited as `Anonymous`
  (`ANONYMOUS_CONTRIBUTOR`).

## Alerts

With the optional secret `MODERATION_SLACK_WEBHOOK` set, the server posts to Slack
(`src/services/moderation-alert.ts`):

| Alert | Sent when | Says |
| --- | --- | --- |
| Queue | A change is queued | How many changes are waiting and how long the oldest has waited |
| Feedback | Feedback is sent | How many messages arrived in the last `FEEDBACK_ALERT_WINDOW_HOURS` hours |
| Removal | A toilet is removed directly | How many toilets were removed in the last `REMOVAL_ALERT_WINDOW_HOURS` hours, and the latest one |
| Daily cap | An account reaches `ACCOUNT_DAILY_CAP` and its change is queued | The cap and the toilet |
| Export | The scheduled [dataset export](../apps/toiletmap-server/docs/operations/dataset-export.md) fails or refuses to publish | That it failed or was refused |
| Daily summary | The daily cron runs, unless nothing happened and nothing is waiting | The Overview's activity counts for the last `DAILY_ACTIVITY_HOURS` hours, the queue and its oldest wait, and the export's result |

The queue, feedback and removal alerts post when their count reaches a step
(`isModerationAlertThreshold`) and otherwise at most once per worker isolate every
`MODERATION_ALERT_INTERVAL_MS`; the daily-cap alert posts once per account in that time.
Messages hold counts and admin links only, never names, emails, IPs, subs, removal reasons or
anything a person typed.

## Tests

`test/integration/loos.trust.spec.ts`, `loos.write-guards.spec.ts`, `loos.daily-cap.spec.ts`,
`loos.write-mode.spec.ts`, `loos.write-access.spec.ts`, `loos.contributor-access.spec.ts`,
`write-attribution.spec.ts` and the `pending-change.*` specs. Specs that send anonymous
changes call `allowAnonymousContributions()` (`test/integration/utils/test-client.ts`), which
sets `contributor_access` to `anonymous` for that file.
`test/unit/write-routes.test.ts` lists every route of the app that is not a GET, so a new one
fails until it is reviewed against this page.
Tests set the daily cap very high (`test/integration/utils/env.ts`) and fake KV with
`test/integration/utils/kv-fake.ts`.
