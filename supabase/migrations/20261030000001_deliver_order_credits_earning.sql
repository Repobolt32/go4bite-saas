-- VC-5.2 follow-up (found by the payout-slab acceptance gate): deliver_order
-- credited riders.total_earnings but never recorded p_rider_earning on the
-- order row. The slab feature computes a zero-earning stop's payout at
-- delivery time (riderActions markOrderAsDeliveredRider), and every surface
-- that reconciles payouts — rider dashboard "today", weekly payouts panel,
-- settlement compute, daily reports — sums orders.rider_earning, so the
-- recomputed stop fee vanished from the ledger while the rider aggregate
-- grew. Persist the authoritative per-stop earning atomically with the
-- status flip; for rows that already carry their earning this is a no-op.
-- Restaurant-neutral: no per-restaurant values.

CREATE OR REPLACE FUNCTION public.deliver_order(
  p_order_id UUID,
  p_rider_id UUID,
  p_rider_earning NUMERIC
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.orders
  SET order_status = 'delivered',
      delivered_at = NOW(),
      rider_earning = p_rider_earning,
      payment_status = CASE
        WHEN payment_method = 'cod' AND payment_status IN ('pending', 'failed') THEN 'paid'
        ELSE payment_status
      END
  WHERE id = p_order_id
    AND rider_id = p_rider_id
    AND order_status = 'out_for_delivery'
    AND pickup_otp_verified_at IS NOT NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found or delivery proof missing';
  END IF;

  UPDATE public.riders
  SET total_deliveries = total_deliveries + 1,
      total_earnings = total_earnings + p_rider_earning
  WHERE id = p_rider_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rider not found';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.deliver_order(UUID, UUID, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deliver_order(UUID, UUID, NUMERIC) TO service_role;
