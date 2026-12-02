# Runbook: incidents

An incident is anything that stops people finding or trusting a toilet, damages the data,
or might expose personal data. When in doubt, call it one: closing a false alarm costs
nothing.

## 1. Set the severity

| Severity | Examples | Respond |
| --- | --- | --- |
| **SEV1** | Site or API down for everyone; the map being damaged faster than it can be fixed; personal data exposed or a secret leaked. | Now, any hour. |
| **SEV2** | A key flow broken (sign-in, edits, the Flutter app, the dataset); vandalism contained but not yet undone. | Same day. |
| **SEV3** | One minor feature degraded, with a workaround; a single bad edit. | Next working day. |

Raise or lower it as you learn more. Any possible personal-data breach is SEV1 until you
know otherwise.

## 2. Who does what

| Role | Does | Who |
| --- | --- | --- |
| Lead | Decides, keeps the log, calls the end. | `TODO(owner)` |
| Hands | Runs the commands. | `TODO(owner)` |
| Comms | Tells users and partners. | `TODO(owner)` |
| Data protection lead | Decides on the ICO report. | `TODO(owner)` |

In a small team one person may hold every role. Say so in the log.

**Owner access needed for most fixes:** Cloudflare account, Auth0 tenant, Supabase
project, GitHub admin, Vercel team. `TODO(owner)`: list who holds each, and a backup.

## 3. Contain first

Stop the damage before you look for the cause. Pick the row that fits:

| Problem | First move |
| --- | --- |
| Map data being damaged (vandal, script, bad bulk edit) | Set `write_mode` to `read-only` (or `queue`): [kill-switch.md](kill-switch.md). Block the account in Auth0 (Users, the user, Block). |
| A bad deploy | Roll the worker back: [../deployment.md, Rolling back](../deployment.md#rolling-back). |
| A secret leaked | Revoke or rotate it now, accepting downtime: [credential-rotation.md](credential-rotation.md). |
| Personal data exposed | `write_mode` `read-only`, take the leaking page or route offline (roll back), then [step 5](#5-personal-data-breach-the-72-hour-step). |
| An admin account misused | Remove its `access:admin` in `/admin/users/admin` **and** block it in Auth0 (blocking alone does not end an admin session). |
| The site is down after cutover | [cutover-and-rollback.md, Rollback](cutover-and-rollback.md#rollback). |
| Supabase, Cloudflare or Auth0 down | Check their status pages (status.supabase.com, cloudflarestatus.com, status.auth0.com). Nothing to roll back; post a notice and wait. |

Before #42 merges there is no kill switch: block the account in Auth0 and roll back.
Until the cutover, the **legacy site still writes to the same database** and ignores
`write_mode`: stop writes there as well (its read-only flag, or its Vercel deployment).

## 4. Keep a log

From the first minute, in one place (`TODO(owner)`: a private Slack channel or doc, never a
public issue or this repository):

- times in UTC;
- what you saw, what you did, what changed;
- who was told, and when.

The log is the source for the review and for any ICO report.

## 5. Personal data breach: the 72-hour step

A breach is any loss, change, disclosure of, or access to personal data that should not
have happened. Ours includes: feedback text and emails, contributor handles, Auth0 subs and
account details, IP addresses on queued changes, and anything in backups or logs.

1. **Note when you became aware.** The 72 hours run from then, including weekends.
2. **Assess:** what data, how many people, who could see it, whether it is still exposed.
3. **Decide whether to report.** Under UK GDPR Article 33 the controller (Public Convenience
   Ltd) must report to the ICO within 72 hours unless the breach is unlikely to put people's
   rights and freedoms at risk. If unsure, report: you can add details later.
   - Report online at ico.org.uk ("Report a breach") or by phone on 0303 123 1113.
   - ICO registration number: `TODO(owner)`.
4. **Tell the people affected** without undue delay if the risk to them is high (Article 34):
   what happened, what data, what we have done, what they can do.
5. **Record it either way.** Every breach goes in the breach record, with the decision and
   the reason, even when it is not reported (Article 33(5)). `TODO(owner)`: where the breach
   record lives.
6. If a supplier is involved (Auth0, Supabase, Cloudflare, Vercel), ask them for their
   account of it and keep their reply with the record.

## 6. Fix and recover

- Undo data damage: [revert-by-account.md](revert-by-account.md); for single toilets, the
  history in `/admin/loos/<id>`; as a last resort, [restore.md](restore.md).
- Fix the code with a normal PR. The deploy pipeline ships it on merge.
- Lift containment in reverse order: `write_mode` back to `open` last, and only once the
  fix is live and checked.

## 7. Communicate

- **Users:** `TODO(owner)`: where to post (site notice, social accounts). Say what is
  affected, what still works, and when you will update next.
- **Partners and API users:** `TODO(owner)`: contact list (Explorer, data reusers, the
  Flutter app's users through the store listing if needed).
- **Moderators:** tell them if writes are paused or queued, so they know why the queue
  changed.
- Keep it plain and factual. No personal data, no security detail that helps an attacker.

## 8. Review afterwards

Within five working days for SEV1 and SEV2. Blameless: look at what let it happen, not who.

Write down:

- summary and impact (who, how long, what data);
- timeline (from the log);
- cause, and why it was not caught earlier;
- what went well, what did not;
- actions, each with an owner and a date.

Keep reviews that mention personal data or security detail out of this public repository
(`TODO(owner)`: where). Update the runbooks with anything that was wrong or missing.
