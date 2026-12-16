-- Local development only: the password in wrangler.jsonc's localConnectionString.
--
-- config.toml lists this file under [db.seed], so `supabase start` and `supabase db reset`
-- run it after the migrations. `supabase db push` never sends seed files to a remote
-- database, so staging and production never get this password.
ALTER ROLE toiletmap_web WITH PASSWORD 'toiletmap_web';
