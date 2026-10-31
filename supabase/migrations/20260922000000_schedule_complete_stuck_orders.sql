-- Schedule the 2-hour stuck-order auto-complete via pg_cron (calls the RPC
-- directly — same pattern as auto-reject-expired-orders in phase5_owner_dashboard.sql).
-- DO-guard keeps re-runs of apply_migrations.mjs from duplicating the job.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'complete-stuck-orders') THEN
    PERFORM cron.schedule(
      'complete-stuck-orders',
      '*/15 * * * *',
      'SELECT public.auto_complete_stuck_orders();'
    );
  END IF;
END
$$;
