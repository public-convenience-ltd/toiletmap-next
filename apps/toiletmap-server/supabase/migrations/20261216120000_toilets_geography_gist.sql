-- Index toilets by location.
--
-- The review queue lists, for each new toilet on a page, the toilets already on
-- the map within REVIEW_NEARBY_RADIUS_METRES (PendingChangeService.nearby):
--
--   ... WHERE loo.active = TRUE
--         AND ST_DWithin(loo.geography, <point>::geography, <radius + 1 m>)
--         AND ST_DistanceSphere(loo.geography::geometry, <point>) <= <radius>
--
-- Without this index ST_DWithin cannot narrow the rows, so the query reads the
-- whole table once for every new toilet on the page.
--
-- Legacy-compatible: an index only (no column, constraint or trigger change).
--
-- Deploy note: CREATE INDEX (not CONCURRENTLY, which cannot run inside the
-- migration transaction) holds a SHARE lock on public.toilets while it scans
-- the table once, so toilet writes from both apps wait for that scan. Merge
-- outside busy hours, or build it by hand first, outside a transaction:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_toilets_geography
--     ON public.toilets USING GIST (geography);
--
-- and this migration becomes a no-op. If a concurrent build fails it leaves an
-- INVALID index behind: drop it (rollback line below) before trying again.
--
-- Rollback:
--   DROP INDEX IF EXISTS public.idx_toilets_geography;

CREATE INDEX IF NOT EXISTS idx_toilets_geography
  ON public.toilets USING GIST (geography);
