# Runbook: incidents

**When:** anything stops people finding or trusting a toilet, damages the data, or might
expose personal data. If unsure, call it an incident.
**Who:** whoever notices starts it; the roles below take over.

## 1. Severity

| Severity | Examples | Respond |
| --- | --- | --- |
| SEV1 | Site or API down for everyone; the map damaged faster than it can be fixed; personal data exposed; a secret leaked | Now, any hour |
| SEV2 | Sign-in, edits, the Flutter app or the dataset broken; vandalism stopped but not undone | Same day |
| SEV3 | A minor feature broken with a workaround; one bad edit | Next working day |

A possible personal-data breach is SEV1 until shown otherwise.

## 2. Roles

| Role | Does | Who |
| --- | --- | --- |
| Lead | Decides, keeps the log, ends the incident | `TODO(owner)` |
| Hands | Runs the commands | `TODO(owner)` |
| Comms | Tells users and partners | `TODO(owner)` |
| Data protection lead | Decides on the ICO report | `TODO(owner)` |

One person may hold every role. `TODO(owner)`: who holds the Cloudflare, Auth0, Supabase,
GitHub and Vercel accounts, and a backup for each.

## 3. Contain first

| Problem | First move |
| --- | --- |
| Map data being damaged | `write_mode` `queue` or `read-only` ([kill switch](kill-switch.md)); block the account in Auth0 (User Management, Users, the user, Block) |
| A bad deploy | Roll the worker back ([deployment](../deployment.md#rolling-back)) |
| A secret leaked | Revoke it now, accepting downtime ([credential rotation](credential-rotation.md)) |
| Personal data exposed | `write_mode` `read-only`; roll back or take the leaking route offline; then [step 5](#5-personal-data-breach-72-hours) |
| An admin account misused | Remove its `access:admin` **and** block it in Auth0: blocking alone does not end an admin session |
| Site down after the cutover | [Cutover rollback](cutover-checklist.md#rollback) |
| Supabase, Cloudflare or Auth0 down | Check status.supabase.com, cloudflarestatus.com, status.auth0.com; post a notice and wait |

Until the cutover, the legacy site writes to the same database and ignores `write_mode`:
stop writes there too.

## 4. Keep a log

From the first minute, in one private place (`TODO(owner)`: a private Slack channel or doc,
never a public issue or this repository): UTC times, what you saw, what you did, who you
told. It feeds the review and any ICO report.

## 5. Personal data breach: 72 hours

A breach is any unintended loss, change, disclosure of, or access to personal data. Ours:
feedback text and emails, contributor names, Auth0 ids and account details, IP addresses on
queued changes, and the same in backups and logs.

1. Note when you became aware. The 72 hours run from then, weekends included.
2. Assess: what data, how many people, who could see it, whether it is still exposed.
3. Report to the ICO within 72 hours unless the breach is unlikely to risk people's rights
   and freedoms (UK GDPR Article 33). If unsure, report; details can follow. Report at
   ico.org.uk ("Report a breach") or on 0303 123 1113. ICO registration number:
   `TODO(owner)`.
4. If the risk to people is high, tell them without undue delay (Article 34): what
   happened, what data, what we did, what they can do.
5. Record every breach, reported or not, with the decision and the reason (Article 33(5)).
   `TODO(owner)`: where the breach record lives.
6. If a supplier is involved (Auth0, Supabase, Cloudflare, Vercel), get their account and
   keep it with the record.

## 6. Fix and recover

- Undo data damage: [revert one account](revert-by-account.md); single toilets from their
  history in `/admin/loos/<id>`; as a last resort, [restore](restore.md).
- Fix the code with a normal PR; the pipeline deploys it on merge.
- Lift containment last: `write_mode` back to `open` once the fix is live and checked.

## 7. Communicate

- Users: `TODO(owner)`: where to post (site notice, social accounts). Say what is affected,
  what still works, and when the next update comes.
- Partners and API users: `TODO(owner)`: the contact list.
- Moderators: tell them when writes are paused or queued.

Keep it factual: no personal data, and no detail that helps an attacker.

## 8. Review

Within five working days for SEV1 and SEV2. Blameless. Write the impact, the timeline from
the log, the cause and why it was not caught, and actions with an owner and a date. Keep
reviews with personal data or security detail out of this repository (`TODO(owner)`:
where). Fix any runbook that was wrong.
