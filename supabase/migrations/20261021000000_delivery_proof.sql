-- VC-5.2: earnings require proof of delivery.
--
-- out_for_delivery is only reachable through verifyPickupOtp (pickup code
-- verified at the restaurant), so record that proof on the order and require
-- it in deliver_order. Combined with the GPS-arrival check in
-- markOrderAsDeliveredRider, a forged status flag can no longer credit
-- total_deliveries / total_earnings (and therefore no BONUS_6/10 progress).
--
-- Restaurant-neutral: no per-restaurant values.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS pickup_otp_verified_at TIMESTAMPTZ;

-- Backfill in-flight historical rows so orders already handed over remain
-- deliverable; no data is removed.
UPDATE public.orders
SET pickup_otp_verified_at = COALESCE(rider_started_at, NOW())
WHERE order_status IN ('out_for_delivery', 'delivered')
  AND pickup_otp_verified_at IS NULL;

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
