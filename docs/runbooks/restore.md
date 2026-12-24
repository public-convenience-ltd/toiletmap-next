# Runbook: restore the database

**When:** data is gone that the audit history cannot bring back (a dropped or truncated
table, a mass change outside the audited tables, a corrupted database). Also the restore
drill: before launch, then every six months.
**Who:** the owner (needs the Supabase project and the `postgres` password).

Production is Supabase project `bdidtbneqztkyuqztmay`; staging is `lykcwaobnqoeincpwtws`
(`PRODUCTION_PROJECT_ID` and `STAGE_PROJECT_ID` in the migration workflows).

Most data problems need no restore: try [fix and recover](incident.md#6-fix-and-recover)
first. Fix a bad migration forward with a new one ([deployment](../deployment.md#rolling-back)).

## Backups

From the Supabase dashboard (the project, Database, Backups):

| | |
| --- | --- |
| Plan tier | `TODO(owner)` |
| Daily backups kept for | `TODO(owner)` |
| Point-in-time recovery (PITR): on or off, and how far back | `TODO(owner)` |
| "Restore to a new project" offered | `TODO(owner)` |
| Where manual dumps are kept, and for how long | `TODO(owner)` |

Until this table is filled in, nobody has checked which backups exist or how far back they
go: take a [manual backup](#manual-backup) before anything risky.

Backups hold personal data (feedback emails, contributor names, Auth0 ids, IP addresses on
queued changes). Keep them encrypted, never in this repository, and delete copies you no
longer need.

## Manual backup

Take one before the cutover and before any migration that rewrites data. Docker must be
running (`supabase db dump` runs `pg_dump` in it). The password is read without echo, so it
stays out of shell history. The files go to a temporary folder outside the repository, so
they are never committed:

```bash
cd apps/toiletmap-server
printf 'postgres password: '; read -rs PGPW; echo
PGPW_ENC=$(printf '%s' "$PGPW" | python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.stdin.read(), safe=""))')
DB_URL="postgresql://postgres.bdidtbneqztkyuqztmay:${PGPW_ENC}@aws-0-eu-west-2.pooler.supabase.com:5432/postgres?sslmode=require"
OUT=$(mktemp -d)
pnpm exec supabase db dump --db-url "$DB_URL" -f "$OUT/roles.sql" --role-only
pnpm exec supabase db dump --db-url "$DB_URL" -f "$OUT/schema.sql"
pnpm exec supabase db dump --db-url "$DB_URL" -f "$OUT/data.sql" --data-only --use-copy
unset PGPW PGPW_ENC DB_URL
echo "$OUT"
```

Note the time, and move the three files somewhere encrypted at once.

## Restore into a scratch project

Used by the drill and by a real restore. Never drill by restoring over production: that
replaces the whole database and takes the site down.

1. Pick a restore point (a daily backup, or a PITR time) and note it. Start a timer.
2. Restore:
   - If Backups offers **Restore to a new project**, use it. Name the project
     `toiletmap-restore-YYYY-MM-DD`.
   - Otherwise create an empty project in the same organisation and region and load the
     latest manual dump. Build `SCRATCH_DB_URL` as `DB_URL` above, set `OUT` to the dump's
     folder, then `unset` the URL:

     ```bash
     psql --single-transaction --variable ON_ERROR_STOP=1 \
       --file "$OUT/roles.sql" --file "$OUT/schema.sql" \
       --command 'SET session_replication_role = replica' \
       --file "$OUT/data.sql" \
       --dbname "$SCRATCH_DB_URL"
     ```

3. Check: run these on the scratch project and on production, and compare.

   ```sql
   SELECT count(*) AS toilets, count(*) FILTER (WHERE active) AS active,
          max(updated_at) AS last_update FROM public.toilets;
   SELECT count(*) AS versions, max(ts) AS last_version FROM audit.record_version;
   SELECT count(*) AS areas FROM public.areas;
   SELECT count(*) AS pending FROM public.pending_change;
   SELECT count(*) AS feedback FROM public.feedback;
   SELECT rolname, rolcanlogin FROM pg_roles WHERE rolname LIKE 'toiletmap_web%';
   SELECT table_schema, table_name FROM information_schema.tables
   WHERE table_schema IN ('public', 'audit') ORDER BY 1, 2;
   SELECT schemaname, tablename, policyname, roles FROM pg_policies
   WHERE schemaname IN ('public', 'audit') ORDER BY 1, 2, 3;
   SELECT extname, extversion FROM pg_extension WHERE extname = 'postgis';
   -- After a Supabase restore only (a dump leaves out supabase_migrations):
   SELECT max(version) AS last_migration FROM supabase_migrations.schema_migrations;
   ```

   **Pass:** `last_version` is at or just before the restore point; counts differ only by
   changes since then; the tables, policies, PostGIS version and `toiletmap_web` roles match;
   and after a Supabase restore the last migration matches the newest file in
   `apps/toiletmap-server/supabase/migrations/` at the restore point.
4. Stop the timer: that is the restore time.

For the drill, delete the scratch project the same day (it is a full copy of personal data)
and add a row to the log below.

## Real restore

1. Open an [incident](incident.md). Set `write_mode` to `read-only` ([kill switch](kill-switch.md)),
   and stop legacy writes while it still uses this database. Direct SQL is not stopped by
   either.
2. Take a manual backup of the current state, even if it is damaged. It holds everything
   written after the restore point.
3. Choose:
   - **Copy back what was lost (preferred).** Restore into a scratch project as above, then
     copy only the missing rows or tables into production with SQL. Later changes are kept.
     Set `updated_at = now()` on toilets you copy back: map clients only fetch toilets
     changed since their last sync (`/api/loos/updates`).
   - **Restore in place (last resort).** PITR or a daily backup over production, from the
     Backups page. The site is down while it runs and every change since the restore point
     is lost. Supabase support can help (dashboard, Support). Before you start, list what
     will be lost, from production or the step 2 backup:

     ```sql
     SELECT record ->> 'id' AS loo_id, op, ts FROM audit.record_version
     WHERE table_name = 'toilets' AND ts > '<restore point>' ORDER BY ts;
     SELECT id, status, submitted_at FROM public.pending_change
     WHERE submitted_at > '<restore point>' OR reviewed_at > '<restore point>';
     SELECT count(*) FROM public.feedback WHERE created_at > '<restore point>';
     ```

     Afterwards, make those toilet changes again through the site, so map clients sync
     them; browsers that synced after the restore point keep the lost versions until the
     toilet changes again or they download the whole map again. Queued changes submitted
     since then are gone, and ones reviewed since then are pending again: tell the
     moderators.
4. Run the checks in [Restore into a scratch project](#restore-into-a-scratch-project), step 3,
   on production, then the [smoke tests](cutover-checklist.md#smoke-tests). After an in-place
   restore, also redo any [credential rotation](credential-rotation.md) done since the restore
   point (it brings back the old roles and passwords) and check `/health/ready`.
5. Re-run [erase-contributor.md](erase-contributor.md) for every erasure done after the
   restore point: the restore brought those names back.
6. Set `write_mode` back to `open`, and re-enable legacy writes if you stopped them.

## Drill log

| Date | Who | Supabase restore or dump | Restore point | Restore time | Result |
| --- | --- | --- | --- | --- | --- |
| | | | | | |
