-- A daily snapshot of the dataset's headline statistics, so trend charts are possible later:
-- a day that is not recorded is lost.
--
-- One row per UTC day, written once by the worker's scheduled() handler
-- (src/services/statistics-snapshot.ts) with INSERT ... ON CONFLICT (day) DO NOTHING, so a
-- rerun the same day changes nothing. Aggregates only: counts of toilets, never a toilet, a
-- name, a contributor or a removal reason.
--
--   day                   the UTC date of the scheduled run
--   generated_at          when the counts were read
--   source                'snapshot' (the cron); 'archive' and 'reconstructed' are kept
--                         for rows backfilled later from the R2 archive or the audit trail
--   verified_window_days  "verified recently" means verified_at within this many days
--                         (VERIFIED_WINDOW_DAYS in src/services/loo/statistics.ts)
--   active, removed       toilets with active true / false
--   verified_recently     active toilets verified within the window
--   feature_answers       per feature, active toilets by answer:
--                         {"accessible": {"yes": n, "no": n, "unknown": n}, ...}
--
-- Legacy-compatible: a new table only. Nothing the legacy site reads or writes changes.
--
-- Grants follow public.pending_change (20260501000000_add_pending_change.sql): the worker's
-- role toiletmap_web gets SELECT and INSERT (no UPDATE or DELETE: a recorded day is never
-- rewritten by the app), with row-level security on and a policy for each. anon and
-- authenticated (the unused Supabase Data API roles) get nothing, as for every app table
-- since 20261124000000_harden_grants_and_functions.sql; the REVOKE repeats that explicitly.
--
-- Rollback:
--   DROP TABLE IF EXISTS public.dataset_statistics_daily;

CREATE TABLE IF NOT EXISTS public.dataset_statistics_daily (
  day                  date        PRIMARY KEY,
  generated_at         timestamptz NOT NULL DEFAULT now(),
  source               text        NOT NULL DEFAULT 'snapshot'
                                   CHECK (source IN ('snapshot', 'archive', 'reconstructed')),
  verified_window_days integer     NOT NULL CHECK (verified_window_days > 0),
  active               integer     NOT NULL CHECK (active >= 0),
  removed              integer     NOT NULL CHECK (removed >= 0),
  verified_recently    integer     NOT NULL CHECK (verified_recently >= 0),
  feature_answers      jsonb       NOT NULL CHECK (jsonb_typeof(feature_answers) = 'object')
);

ALTER TABLE public.dataset_statistics_daily OWNER TO postgres;

REVOKE ALL ON TABLE public.dataset_statistics_daily FROM anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.dataset_statistics_daily TO toiletmap_web;

ALTER TABLE public.dataset_statistics_daily ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS select_policy ON public.dataset_statistics_daily;
CREATE POLICY select_policy ON public.dataset_statistics_daily
    FOR SELECT
    TO toiletmap_web
    USING (true);

DROP POLICY IF EXISTS insert_policy ON public.dataset_statistics_daily;
CREATE POLICY insert_policy ON public.dataset_statistics_daily
    FOR INSERT
    TO toiletmap_web
    WITH CHECK (true);
