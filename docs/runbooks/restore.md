# Runbook: restore the database

The production database is the Supabase project `bdidtbneqztkyuqztmay` (Postgres 15).
Staging is `lykcwaobnqoeincpwtws` (Postgres 17). Every step here is **[Owner]**: it needs the
Supabase project and the `postgres` password.

## Before you restore anything

Most data problems do not need a restore:

- **Vandalism or a bad script:** stop it with [kill-switch.md](kill-switch.md), then undo it
  with [revert-by-account.md](revert-by-account.md). `audit.record_version` keeps every
  earlier version of every toilet, so you lose nothing else.
- **One toilet wrong:** fix it in `/admin/loos/<id>`, using its history.
- **A bad migration:** fix forward with a new migration (see
  [../deployment.md](../deployment.md#rolling-back)).

Restore only when data is gone that the audit history cannot bring back (a dropped or
truncated table, a mass delete outside the audited tables, a corrupted database).

## What backups exist

`TODO(owner)`: fill in from the Supabase dashboard (the project, Database, Backups) and keep
it current.

| Question | Answer |
| --- | --- |
| Plan tier | `TODO(owner)` |
| Daily backups kept for | `TODO(owner)` |
| Point-in-time recovery (PITR) on, and how far back | `TODO(owner)` |
| "Restore to a new project" offered on the Backups page | `TODO(owner)` |
| Where manual dumps are kept, and for how long | `TODO(owner)` (encrypted; they hold personal data) |

Backups hold personal data (feedback emails, contributor handles, Auth0 subs, IPs on queued
changes). Keep them out of this repository and delete copies you no longer need.

## Manual backup (before cutover and before risky changes)

Take one before cutover day (S9 step 1) and before any migration that rewrites data. Note the
time; if PITR is on, also note it as your restore point. `supabase db dump` runs `pg_dump`
in Docker, so Docker must be running.

The password is read without echo and URL-encoded in the shell, so it never appears in
your shell history:

```bash
cd apps/toiletmap-server
printf 'postgres password: '; read -rs PGPW; echo
PGPW_ENC=$(printf '%s' "$PGPW" | python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.stdin.read(), safe=""))')
DB_URL="postgresql://postgres.bdidtbneqztkyuqztmay:${PGPW_ENC}@aws-0-eu-west-2.pooler.supabase.com:5432/postgres?sslmode=require"
pnpm exec supabase db dump --db-url "$DB_URL" -f roles.sql --role-only
pnpm exec supabase db dump --db-url "$DB_URL" -f schema.sql
pnpm exec supabase db dump --db-url "$DB_URL" -f data.sql --data-only --use-copy
unset PGPW PGPW_ENC DB_URL
```

Move the three files somewhere encrypted at once.

## Restore drill (before launch, then every six months)

The goal is to prove a backup can be restored and to know how long it takes. **Never drill
by restoring over production.** An in-place restore replaces the whole database and takes the
site down.

1. **Pick a restore point.** A recent daily backup, or a PITR time a few hours ago. Note it.
2. **Restore into a scratch project.** Start a timer.
   - If the Backups page offers **Restore to a new project**, use it, with the restore point
     from step 1. Name the project `toiletmap-restore-drill-YYYY-MM-DD`.
   - Otherwise create an empty scratch project in the same organisation and region, and load
     the latest manual dump into it:

     ```bash
     psql --single-transaction --variable ON_ERROR_STOP=1 \
       --file roles.sql --file schema.sql \
       --command 'SET session_replication_role = replica' \
       --file data.sql \
       --dbname "$SCRATCH_DB_URL"
     ```

     Build `SCRATCH_DB_URL` the same way as `DB_URL` above (the scratch project's ref and
     password), and `unset` it afterwards.

     This proves the dump, not Supabase's own backups. Note which you tested in the log.
3. **Check the data.** Run this on the scratch project, then on production, and compare:

   ```sql
   SELECT count(*) AS toilets, count(*) FILTER (WHERE active) AS active,
          max(updated_at) AS last_update
   FROM public.toilets;
   SELECT count(*) AS versions, max(ts) AS last_version FROM audit.record_version;
   SELECT count(*) AS areas FROM public.areas;
   SELECT count(*) AS pending FROM public.pending_change;
   SELECT count(*) AS feedback FROM public.feedback;
   SELECT rolname, rolcanlogin FROM pg_roles WHERE rolname LIKE 'toiletmap_web%';
   SELECT table_schema, table_name FROM information_schema.tables
   WHERE table_schema IN ('public', 'audit') ORDER BY 1, 2;
   SELECT tablename, policyname, roles FROM pg_policies WHERE schemaname = 'public'
   ORDER BY 1, 2;
   ```

   After a **Supabase restore** only, also compare the last migration. A dump does not
   include Supabase's internal schemas, `supabase_migrations` among them, so this query
   fails on a project loaded from a dump:

   ```sql
   SELECT max(version) AS last_migration FROM supabase_migrations.schema_migrations;
   ```

   **Pass:** `last_version` is at or just before the restore point; counts differ from
   production only by changes made since then; the table and policy lists match production;
   `toiletmap_web` exists; and, after a Supabase restore, the last migration matches.
4. **Stop the timer** when the checks pass. That is your restore time.
5. **Delete the scratch project** the same day. It is a full copy of personal data.
6. **Record the drill** in the log below and commit it.

## Real restore

1. Open an incident ([incident.md](incident.md)). Set `write_mode` to `read-only`
   ([kill-switch.md](kill-switch.md)), and put the legacy site into read-only too while it
   still writes to this database. Nothing should write while you work.
2. Take a manual backup of the current state first (above), even if it is damaged.
3. Choose:
   - **Copy back what was lost (preferred).** Restore into a new project as in the drill,
     then copy only the missing rows or tables back into production with SQL. Everything
     written since the restore point is kept.
   - **Restore in place (last resort).** PITR or a daily backup over production. The site is
     down while it runs, and **every change since the restore point is lost**. Supabase
     support can help (dashboard, Support).
4. Check with the queries from the drill, then smoke-test the site
   ([cutover-and-rollback.md](cutover-and-rollback.md#smoke-tests)).
5. Re-run [erase-contributor.md](erase-contributor.md) for every erasure request completed
   after the restore point: the restore brought those names back.
6. Set `write_mode` back to `open` and re-enable legacy writes if they were on before.

## Drill log

| Date | Who | Method (Supabase restore / dump) | Restore point | Restore time | Result | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| | | | | | | |
