# Accepted risks

> **DRAFT. Not in force until the owner signs it (launch plan stage S6, decision B24).**
> Drafted by Claude on 2026-12-02 from the launch plan and the security audit of
> 2026-11-18. Each entry needs an owner decision: accept it, or fix it before launch.

These are security risks we know about and choose to launch with. Each entry says what
could go wrong, what limits the damage today, and when we look at it again.

Only risks on this list are accepted. Every other audit finding is either fixed or a
launch blocker. The S6 exit rule is: no open critical or high finding, and every medium
fixed or listed here.

Audit ids (H4, M5, L10 and so on) refer to the 2026-11-18 audit. "S2" means the write
safety work in PR #42; until that PR is merged, the limits it adds are not live.

## Summary

| Id | Risk | Audit ref | Decision |
| --- | --- | --- | --- |
| AR-1 | New accounts can write straight away, with no probation | H4 | ☐ accept ☐ fix first |
| AR-2 | Some heavy reads are still costly (proximity scan, `/updates` window) | M4 | ☐ accept ☐ fix first |
| AR-3 | The anonymous moderation queue can be flooded | M5 | ☐ accept ☐ fix first |
| AR-4 | One maintainer can merge to `main`, which migrates and deploys production | M7 | ☐ accept ☐ fix first |
| AR-5 | A preview Cloudflare token can still reach the production workers | H3 (residual) | ☐ accept ☐ fix first |
| AR-6 | The first migration sets a public password for `toiletmap_web` | H1 (residual) | ☐ accept ☐ fix first |
| AR-7 | Anyone can mark a toilet as verified | L10 | ☐ accept ☐ fix first |
| AR-8 | No Turnstile (bot check) on feedback or anonymous writes | M5, N4 | ☐ accept ☐ fix first |
| AR-9 | Production stays on Postgres 15.1 until after cutover (only if N5 is deferred) | N5 | ☐ accept ☐ not needed |
| AR-10 | Old app installs embed the routing (ORS) key | S5 | ☐ accept ☐ fix first |
| AR-11 | Advisories in build-only tooling, with no fix old enough to install | L22 | ☐ accept ☐ fix first |
| AR-12 | Low findings deferred to after launch | authz-11, -15, -16, B7 | ☐ accept ☐ fix first |

## AR-1. New accounts write straight away (no probation)

**Risk.** Anyone can create an account and sign in. From then on their edits, moves and
removals go live at once. There is no check on account age, edit history or verified
email. A group of new accounts could remove or move many toilets before anyone notices.

**Why accept.** A probation tier needs a contributor table or an Auth0 Action, plus
moderator time for every new contributor's first edits. Decision B11 chose daily caps
and an alert instead.

**What limits it (S2).**
- Each non-admin account can make 100 removals and moves in a rolling 24 hours. After
  that its changes are queued for review.
- Moves of more than 50 m are queued. Non-admins cannot remove a toilet or clear its
  location through `PUT`.
- Direct removals post a counts-only alert to Slack (at 1, 5, 10, 25 … a day, and at
  most every 10 minutes otherwise). **This only works with `MODERATION_SLACK_WEBHOOK`
  set in production.**
- The `write_mode` kill switch in Workers KV queues or stops all writes within about a
  minute (`docs/runbooks/kill-switch.md`).
- Every write stores the account's Auth0 id, so one account's changes can be reverted
  (`docs/runbooks/revert-by-account.md`), and the account blocked in Auth0.
- Until the legacy site is read-only (S9), the kill switch does not stop its writes.

**Before signing:** harden the Auth0 tenant. Turn on bot detection and breached-password
protection (Attack Protection), and require a verified email, for example with an Auth0
Action that refuses sign-in until the email is verified. These are tenant changes, not
code in this repo. They make mass sign-ups harder. Check that your Auth0 plan includes
them.

**Look again** when the post-launch circuit breaker and revert UI are built, or at the
first vandalism incident.

## AR-2. Some heavy reads are still costly

**Risk.** `GET /api/loos/proximity` measures distance with `ST_DistanceSphere` and no
spatial index, so each call reads the whole `toilets` table (about 16,000 rows).
`GET /api/loos/updates` accepts any `since` date and is never cached, so an old date
returns every change. Repeated calls cost database CPU and egress.

**Why accept.** S1 removed the worst cases (the 12 MB cache-busted reads). The rest
needs a GiST index and a query change, which is planned after launch.

**What limits it (S1).**
- Geohash prefixes must be 4 to 12 base32 characters. Query schemas are strict, and
  cache keys are built from validated values.
- Proximity radius is at most 50 km. Searches wider than 5 km, 4-character geohash
  prefixes, the rich dump, search and metrics take the heavy-read limit (20 a minute per
  IP) on top of the read limit (400 a minute per IP).

**Look again** when "proximity via `ST_DWithin` plus a GiST index" is built (post-launch
backlog), or if Supabase CPU or egress alerts fire.

## AR-3. The anonymous moderation queue can be flooded

**Risk.** Anonymous changes are limited to 1 a minute per IP address. Someone with many
addresses (for example an IPv6 range) can fill the queue. There is no de-duplication
and no bulk reject, so real suggestions get buried.

**Why accept.** Nothing queued goes live without a moderator. The fixes (/64 keys,
Turnstile, de-duplication, bulk reject) are post-launch work.

**What limits it.** Queued changes never change the map by themselves. Slack posts a
count when changes are queued (once the webhook is set). The kill switch's `read-only` mode stops new queued
changes too.

**Look again** if the queue grows faster than moderators can clear it.

## AR-4. One maintainer can merge to `main`

**Risk.** A merge to `main` runs production migrations and deploys both workers. With a
single maintainer, nobody else reviews a change before it reaches production. A stolen
maintainer token could do the same. Organisation owners can also bypass the ruleset.

**Why accept.** Only if there is no second maintainer to approve pull requests
(decision B16). Requiring an approval with one maintainer would block every merge.

**What limits it.** Required CI checks on `main`. The `production` GitHub environment
deploys from `main` only. Migrations run on staging first (standing rule). CODEOWNERS for
migrations and workflows (planned in S4). Third-party actions are pinned to commit SHAs.

**Look again** as soon as a second maintainer is named: then require 1 approval on
`main` and remove this entry.

## AR-5. A preview Cloudflare token can reach the production workers

**Risk.** Cloudflare API tokens cannot be limited to one worker. The token that deploys
previews can therefore also overwrite the production workers. Anyone who can push a
branch can run code in the preview deploy job.

**Why accept.** The clean fix is a separate Cloudflare account for previews, which is
post-launch work. S4 gives previews their own token and Auth0 app, which narrows it.

**What limits it.** Only maintainers with write access can push branches. S0 step 6
moves the production secrets into the `production` environment, which only `main` can
use. **This entry assumes that step is done.**

**Look again** when previews move to their own Cloudflare account.

## AR-6. The first migration sets a public password for `toiletmap_web`

**Risk.** `20240816164300_initial_database_setup.sql` sets the `toiletmap_web` role's
password to a value anyone can read in this public repository. A migration that has
already run cannot be changed. Any database built from the migrations (staging, a
restore into a new project, a disaster-recovery rebuild) starts with that password.

**Why accept.** Production no longer accepts it (checked 2026-11-24, audit H1 closed).
Local databases are only reachable from the developer's machine.

**What limits it.** Production uses a different password.

**Before signing:** confirm staging uses a different password too, and add "rotate the
`toiletmap_web` password" to the restore and rebuild runbooks (S7).

## AR-7. Anyone can mark a toilet as verified

**Risk.** `POST /api/loos/:id/verify` needs no account and is not moderated. Someone
could mark out-of-date toilets as recently checked.

**Why accept.** Decision B19 keeps anonymous verify, because quick "it's still here"
confirmations from visitors are useful.

**What limits it.** Verify only sets `verified_at`; it cannot change any other field.
Removed toilets refuse it. Anonymous and blocked callers share the 1-a-minute queued
write limit. With S2, signed-in verifies store the account id.

**Look again** when the post-launch verify throttle table is built.

## AR-8. No Turnstile on feedback or anonymous writes

**Risk.** Bots can post feedback and queue anonymous changes, up to the rate limits.

**Why accept.** The current mobile app cannot send a Turnstile token, so turning it on
would break feedback from the app (decision N4).

**What limits it.** Per-IP rate limits. Feedback is at most 5,000 characters and is never
published. Queued changes need a moderator.

**Look again** when the new app release is widely used and the legacy endpoints reach
their sunset date.

## AR-9. Production on Postgres 15.1 (only if the upgrade is deferred)

**Risk.** Production runs Postgres 15.1 while staging runs 17. Fixes in later 15.x and
17 releases are missing, and staging tests are not a perfect match for production.

**Why accept.** Only if decision N5 defers the upgrade to about a month after cutover.
The upgrade must never happen in the last week before cutover.

**Look again** about a month after cutover. If the upgrade happens before launch, delete
this entry.

## AR-10. Old app installs embed the routing key

**Risk.** Released versions of the mobile app contain the OpenRouteService API key. It
cannot be rotated without breaking those installs.

**Why accept.** Rotating it now would break directions for everyone on an old version.

**What limits it.** S5 restricts the key before the new release. It only reaches a
third-party routing API, not our data.

**Look again** when most users have the new release; then rotate the key.

## AR-11. Advisories in build-only tooling

**Risk.** Dependency scans sometimes report advisories in tools used only to build or
test the code, before a fixed version is 14 days old. Our install rules (pnpm
`minimumReleaseAge`, Renovate) refuse newer versions on purpose.

**Why accept.** Waiting 14 days protects against malicious new releases, which is the
larger risk. These tools are not in the worker bundles.

**What limits it.** Each exception is listed in `osv-scanner.toml` with a reason and an
expiry date, so it comes back for review. The "Dependency Scan (OSV)" CI job runs on
every pull request and weekly.

**Look again** when each entry expires.

## AR-12. Low findings deferred to after launch

| Item | Why it can wait |
| --- | --- |
| Logout is a GET request, admin logout does not end the Auth0 single sign-on session, and sign-in has no PKCE (authz-11, authz-16) | The code exchange runs on the server with a client secret and checks a random state and nonce. A forged logout only signs someone out. |
| The proxy picks its upstream from the Host header by substring (authz-15) | Info level in the audit. The proxy only forwards allow-listed paths, never forwards cookies, and overwrites `X-Forwarded-For`. |
| The site CSP stays report-only until about a week after cutover (B7) | It gives time to catch breakage on the real domain. The `/cms` CSP is enforced before its sign-in goes live. |
| The admin shares the website's Auth0 app | Every admin page checks `access:admin` and the block status against Auth0, cached for at most a minute. |

**Look again** in the first post-launch planning round (S11).

## Review

Review this list at launch, then every 6 months, and whenever an entry's "look again"
condition happens. Remove entries once they are fixed.

## Owner sign-off

I have read each entry above and marked a decision for each one in the summary table.

Signed: ______________________ for Public Convenience Ltd

Date: ______________________
