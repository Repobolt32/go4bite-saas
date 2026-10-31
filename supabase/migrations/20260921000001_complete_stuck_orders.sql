-- Auto-completes riderless out_for_delivery orders older than 2 hours.
-- Called by the /api/cron/complete-stuck-orders cron endpoint.
-- Returns the count of orders it completed.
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
  -- Only riderless orders (Rapido path or manual dispatch).
  -- rider-assigned orders are handled separately by the owner/rider alert logic.
  UPDATE public.orders
  SET
    order_status  = 'delivered',
    delivered_at  = now(),
    updated_at    = now()
  WHERE
    order_status  = 'out_for_delivery'
    AND rider_id  IS NULL
    AND COALESCE(rider_started_at, updated_at, created_at) < v_cutoff;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

-- Grant execute to service_role only (used by supabaseAdmin in cron route).
REVOKE ALL ON FUNCTION public.auto_complete_stuck_orders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auto_complete_stuck_orders() TO service_role;
