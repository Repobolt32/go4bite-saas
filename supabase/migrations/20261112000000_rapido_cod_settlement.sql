-- COD Rapido sweeps must settle revenue. auto_complete_stuck_orders flips an
-- order to delivered, but unlike deliver_order / markDeliveredByOwner it left
-- payment_status='pending' for COD, so auto-completed cash orders never
-- appeared as revenue. Mirror deliver_order's COD settlement here.
-- Restaurant-neutral: no per-restaurant values.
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
         payment_status = CASE
           WHEN payment_method = 'cod' AND payment_status IN ('pending', 'failed') THEN 'paid'
           ELSE payment_status
         END,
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
