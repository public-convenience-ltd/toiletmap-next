# Runbooks

Step-by-step guides for the things you do rarely and under pressure. Each one is short on
purpose: read it top to bottom, then follow the steps.

**Conventions**

- **[Owner]** marks a step only an account owner can do (registrar, Cloudflare zone and
  account, Auth0 tenant, Supabase project, GitHub settings, Vercel). Everything else can be
  done by anyone with a Cloudflare login and a clone of this repository.
- `TODO(owner)` marks a value we do not know yet. Fill it in when you find it and commit the
  change, so the next person does not have to look.
- Commands run from the repository root unless a step says otherwise. Times are UTC.
- This repository is public. Never paste a secret, a personal email or an IP address into a
  runbook, a PR or an issue.

## When something is wrong

| Situation | Start here |
| --- | --- |
| Anything is on fire, or you are not sure | [incident.md](incident.md) |
| Someone or something is damaging the map | [kill-switch.md](kill-switch.md) first, then [revert-by-account.md](revert-by-account.md) |
| A bad deploy | [../deployment.md, Rolling back](../deployment.md#rolling-back) |
| A secret may have leaked, or someone with access leaves | [credential-rotation.md](credential-rotation.md) |
| Data was lost or corrupted | [restore.md](restore.md) |
| Someone asks for their contributions to be erased | [erase-contributor.md](erase-contributor.md) |
| Someone asks for a copy of their data (subject access) | `TODO`: no runbook yet. The plan's S7 asks for one. You have one month to answer. |

## Planned work

| Task | Runbook |
| --- | --- |
| Move the domain to Cloudflare, cut over, roll back, watch the first week | [cutover-and-rollback.md](cutover-and-rollback.md) |
| Rotate any credential | [credential-rotation.md](credential-rotation.md) |
| Restore drill (before launch, then twice a year) | [restore.md](restore.md) |

## All runbooks

| Runbook | What it covers |
| --- | --- |
| [incident.md](incident.md) | Severity, who does what, containment first, comms, the ICO 72-hour breach step, the review afterwards. |
| [cutover-and-rollback.md](cutover-and-rollback.md) | DNS move, zone settings, attaching `api.` and `www.`, the `beta.` rehearsal, legacy read-only, smoke tests, rollback, the 7-day watch list. |
| [credential-rotation.md](credential-rotation.md) | Every credential, where it is used, and how to rotate it without downtime where possible. |
| [restore.md](restore.md) | Backups, the restore drill into a scratch project, a real restore, and the drill log. |
| [kill-switch.md](kill-switch.md) | The `write_mode` setting in KV: hold or stop every write in about a minute. |
| [revert-by-account.md](revert-by-account.md) | Undo everything one account changed since a time (reviewed SQL). |
| [erase-contributor.md](erase-contributor.md) | Right-to-erasure: pseudonymise one contributor (reviewed SQL). |

`kill-switch.md`, `revert-by-account.md` and `erase-contributor.md` arrive with PR #42
(`feat/s2-write-safety`). The links above point at their paths after it merges and do not
work before then.

## Related docs

- [../deployment.md](../deployment.md): the production pipeline, where secrets live, code
  rollback, previews.
- [Dataset export](../../apps/toiletmap-server/docs/operations/dataset-export.md): the daily
  export, its checks, and the comparison with the legacy files.
- [Monitoring](../../apps/toiletmap-server/docs/operations/monitoring.md): logs and metrics.
- [CMS](../../apps/toiletmap-client/docs/cms.md): the `/cms` GitHub sign-in.
- [Client security](../../apps/toiletmap-client/docs/security.md): headers, CSP reports and
  the legacy redirect table.
