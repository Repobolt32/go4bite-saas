-- F10: the 2-hour sweep was written to cover the Rapido flow (rapido_booked_at
-- set, no in-app rider exists). As written it ALSO auto-completes app-managed
-- out_for_delivery orders that merely elapsed 2h — treating time as delivery
-- proof. Scope it back: only Rapido-booked rides auto-complete; app-managed
-- rides require deliver_order (rider confirmation).
-- Byte-identical to 20260922000001_rapido_hardening.sql §3 plus ONE new WHERE
-- condition. The pg_cron job 'complete-stuck-orders' binds by name — unchanged.
CREATE OR REPLACE FUNCTION public.auto_complete_stuck_orders()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
  v_cutoff TIMESTAMPTZ := now() - interval '2 hours';
BEGIN
  UPDATE public.orders
     SET order_status = 'delivered',
         delivered_at = now(),
         auto_completed_at = now(),
         updated_at = now()
   WHERE order_status = 'out_for_delivery'
     AND rapido_booked_at IS NOT NULL
     AND rider_id IS NULL
     AND COALESCE(rider_started_at, updated_at, created_at) < v_cutoff;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_complete_stuck_orders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auto_complete_stuck_orders() TO service_role;
