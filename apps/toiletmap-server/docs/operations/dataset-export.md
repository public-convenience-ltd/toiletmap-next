# Dataset export

Every day the server publishes the open dataset (every active toilet, CC BY 4.0) as JSON and
CSV to an R2 bucket. The client serves the files at `/dataset/latest/*` and
`/dataset/archive/*`, and the `/dataset` page links them.

## How it works

| | |
| --- | --- |
| Code | `src/services/export/`: `export.service.ts` (the run and its guards), `format.ts` (JSON and CSV), `manifest.ts`, `scheduled.ts` (the cron entry). Rows come from `LooService.getAllForExport()`. |
| Schedule | `17 0 * * *` (00:17 UTC), `env.production.triggers.crons` in `wrangler.jsonc` |
| Bucket | `toiletmap-exports`, binding `EXPORTS`, in `env.production` of both workers. The server writes, the client reads. |
| Limits | Workers Paid defaults: 30 s CPU, 128 MB memory per isolate. No `limits` block. |
| Admin | `POST /admin/dataset/regenerate`, a button in the admin |

Preview and local workers have no bucket and no cron. There the run skips with "not
configured" and the admin button is disabled. The client's `/dataset` page says downloads are
only on the live site, and the file routes answer 503.

### Objects

```
latest/toilets.json   latest/toilets.csv     today's files, overwritten daily
latest/manifest.json                         describes the latest files; written last
archive/YYYY-MM-DD/toilets.{json,csv}        one copy per UTC day, never deleted
archive/YYYY-MM-DD/manifest.json             that day's manifest
_state/run.json                              run bookkeeping for the guards; never served
```

The manifest holds `schemaVersion`, `generatedAt`, `date`, `rowCount`, the licence fields
(`licence`, `licenceUrl`, `attribution`, `source`), each file's `key`, `archiveKey`,
`contentType`, `size` and `sha256`, and `archives` (archived days, newest first). Its schema
is `DatasetManifestSchema` in `packages/api-contract`, shared with the site; `manifest.ts`
reads it back.

### Order of writes and guards

1. Read the latest manifest and the run state. Skip if:
   - cron: today's dataset is already published, or a run started within
     `RUN_GUARD_WINDOW_MS` and has not finished;
   - admin: a run started or finished within `RUN_GUARD_WINDOW_MS`.
2. Record the run as started, then read every active toilet.
3. **Sanity guard.** Refuse to publish if there are no rows, or the count fell by more than
   `MAX_ROW_COUNT_DROP` against the previous manifest. Only `_state/run.json` is written; the
   previous files stay published. A cron run then throws, so it shows as failed.
4. Write the archive files, the archive manifest, the latest files, and the latest manifest
   last. Nothing is deleted. If a run fails part-way, the previous manifest stays; only the
   bytes behind `latest/` can be newer than it until the next good run.

The guards read only the latest manifest's header: `schemaVersion` 1, `generatedAt`, `date`,
`rowCount`, and `files` and `archives` as lists. A manifest with that header guards the run
even if the rest is off the schema; the run logs the schema's issue paths and codes. Without
that header (not JSON, or another `schemaVersion`) it counts as no previous manifest: cron
does not skip, and only the empty check applies. The admin's dataset page needs the whole
schema and shows a manifest that fails it as not published.

To publish a genuine drop beyond the guard (a bulk removal, say), delete the latest manifest
and press the admin button. With no previous manifest, only the empty check applies:

```bash
pnpm exec wrangler r2 object delete toiletmap-exports/latest/manifest.json --remote
```

Two runs that start within the same fraction of a second could both pass the guard (R2 has
no lock). They would write the same data, so this is accepted.

## File format

The same columns, order, names and encoding as the legacy export, checked byte for byte
against the legacy files' first records (`test/fixtures/dataset-export/`). Active toilets
only, ordered by id.

- JSON: one array, no whitespace.
- CSV: an unquoted header row, then every cell quoted (`"` doubled), `\n` between rows, no
  trailing newline. Null is an empty cell. `opening_times`, `location` and `areas` are JSON
  text. `longitude` and `latitude` are the last two columns.
- `contributors` and `removal_reason` are never published. The query selects an allowlist of
  columns, so a new column stays private until someone adds it there.
- The site's `/dataset/reference` page documents each column from
  `apps/toiletmap-client/src/utils/datasetFields.ts`. Its test compares that list with
  `EXPORT_CSV_COLUMNS` and `EXPORT_JSON_COLUMNS` in `format.ts` and with these fixtures, so a
  change to the export's columns fails the client's tests until the page is updated.

Differences from legacy:

- **CSV formula neutralising.** A text cell starting with `=`, `+`, `-`, `@`, a tab or a
  carriage return (or their full-width forms) gets a leading `'`. The JSON is unchanged.
- Stable URLs, a manifest with checksums, and a daily archive. Legacy wrote a new Blob URL
  every day; there are no redirects from those.
- Files are named `toilets-YYYY-MM-DD.{json,csv}` on download, and `Content-Type` has
  `charset=utf-8`.
- The new columns `removal_category` and `duplicate_of` are not added: they are only set on
  removed toilets, which the export leaves out.
- The run is at 00:17 UTC, not 00:00.

## Serving (client worker)

`apps/toiletmap-client/src/pages/dataset/[...path].ts` and `src/server/dataset.ts`.

- Only `toilets.json`, `toilets.csv` and `manifest.json` under `latest/` or
  `archive/YYYY-MM-DD/` are served. Anything else, `_state/` included, is a 404.
- `ETag` and `Last-Modified` come from R2. Conditional requests answer 304 or 412. A single
  byte `Range` answers 206, so downloads resume.
- `Cache-Control`: `latest/*` 5 minutes; past archive days one year, `immutable`; today's
  archive one hour (an admin can still regenerate it).
- `Access-Control-Allow-Origin: *`, like the legacy files.
- If the manifest cannot be read, the page says downloads are temporarily unavailable. With
  no manifest, it says the data has not been published yet.

## Owner setup (once)

The account must be on Workers Paid; the Free plan's CPU limit is far too low. Create the
bucket **before deploying either worker to production**. Both bind it, and Cloudflare rejects
a deploy whose bucket is missing:

```bash
pnpm exec wrangler r2 bucket create toiletmap-exports
```

The first files appear after the next 00:17 UTC run, or at once with the admin button.
Dry-run deploys do not need the bucket. The first-run comparison with the legacy export is in
the [cutover checklist](../../../../docs/runbooks/cutover-checklist.md).

## Monitoring and failures

- A **refused** run (empty, or too large a drop) or a **failed** one (database or R2 error)
  logs "Dataset export refused" or "Dataset export failed" at error level. The cron event
  shows an exception. The previous files stay published.
- With `MODERATION_SLACK_WEBHOOK` set, a refused or failed scheduled run also posts to Slack
  ([alerts](../../../../docs/write-safety.md#alerts)). A run killed by the platform still
  posts nothing.
- A run **killed by the platform** logs nothing. The cron event shows `exceededCpu` or
  `exceededMemory`, the manifest keeps the previous `date`, and `_state/run.json` has a
  `startedAt` with no `finishedAt`. Cron runs are not retried: press the button after fixing
  the cause.
- A good run logs "Dataset export published" with `rowCount`, `sizes` and `duration`.
- The retention step (`src/services/retention.ts`) and the statistics snapshot
  (`src/services/statistics-snapshot.ts`, [architecture](../../../../docs/architecture.md#data-model))
  run in the same cron, each on its own. If one fails, it logs "Retention failed" or
  "Statistics snapshot failed" and the cron event shows an exception, but the export and the
  other step are unaffected. A good snapshot logs "Statistics snapshot finished" with the
  day and its counts (`outcome` is `already-recorded` on a rerun the same UTC day).
- Past cron runs: the worker's Settings, Triggers, Cron Events in the Cloudflare dashboard.
- Daily check: `date` in `latest/manifest.json`:

  ```bash
  pnpm exec wrangler r2 object get toiletmap-exports/latest/manifest.json --remote --pipe
  ```

## Cost and limits

| | Per run | Other |
| --- | --- | --- |
| R2 Class A (writes, lists) | About 9 | None |
| R2 Class B (reads) | 2 | 1 per `/dataset` view, download or `HEAD` |
| Storage | About 19 MB a day | About 7 GB a year |
| CPU | A few seconds at most | 30 s limit |
| Memory | The records plus the two encoded files (about 20 + 19 MB for about 16,000 rows) | 128 MB limit |

Operations stay far inside R2's free tier. Storage passes the free 10 GB after about 17
months; add an R2 lifecycle rule on `archive/` if that matters.

Memory would bite first as the data grows. The run loads rows in pages, maps them in place and
encodes each file a chunk at a time (see the comment on `runDatasetExport`). Local
`wrangler dev` does not enforce the 128 MB cap, so watch for `exceededMemory` in production.

## Running it locally

The dev config has no bucket, so run the production env locally. R2 is simulated on disk and
nothing remote is touched:

```bash
cd apps/toiletmap-server
CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=postgresql://toiletmap_web:toiletmap_web@localhost:54322/postgres \
  pnpm exec wrangler dev --env production --test-scheduled --persist-to .wrangler/state
# in another shell
curl "http://localhost:8787/__scheduled?cron=17+0+*+*+*"
```

The log shows "Dataset export published"; a second call shows `skipped`. To serve the files,
build the client for production and run it on the same state:

```bash
cd apps/toiletmap-client
pnpm build:production
pnpm exec wrangler dev -c dist/server/wrangler.json --port 4322 --persist-to ../toiletmap-server/.wrangler/state
curl -I http://localhost:4322/dataset/latest/toilets.csv
```

Tests use an in-memory R2 (`test/integration/utils/r2-fake.ts`):
`test/unit/dataset-export-format.test.ts`, `test/unit/dataset-export-job.test.ts`,
`test/integration/dataset-export.spec.ts` and `test/admin/dataset-export.spec.ts`.
