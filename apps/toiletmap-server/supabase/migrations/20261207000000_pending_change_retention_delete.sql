-- Lets the daily retention purge (src/services/retention.ts, run by the
-- worker's scheduled() handler) delete rejected pending changes.
--
-- The worker connects as toiletmap_web, which could only SELECT, INSERT and
-- UPDATE pending_change (20260501000000_add_pending_change.sql). Clearing old
-- IPs is an UPDATE and needs nothing new. Deleting is limited to rejected rows
-- by the policy below; the application never deletes anything else.
--
-- Additive and idempotent. Rollback:
--   DROP POLICY IF EXISTS delete_rejected_policy ON public.pending_change;
--   REVOKE DELETE ON TABLE public.pending_change FROM toiletmap_web;

GRANT DELETE ON TABLE public.pending_change TO toiletmap_web;

DROP POLICY IF EXISTS delete_rejected_policy ON public.pending_change;
CREATE POLICY delete_rejected_policy ON public.pending_change
    FOR DELETE
    TO toiletmap_web
    USING (status = 'rejected');
