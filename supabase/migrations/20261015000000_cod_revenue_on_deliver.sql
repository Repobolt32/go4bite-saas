-- COD revenue: delivery-closing paths must mark COD orders paid so
-- reportActions (counts payment_status='paid') shows true revenue.

-- 1) Backfill history first (idempotent, guarded, non-destructive):
--    only delivered + COD + still-pending rows.
UPDATE public.orders
SET payment_status = 'paid'
WHERE order_status = 'delivered'
  AND payment_method = 'cod'
  AND payment_status = 'pending';

-- 2) deliver_order RPC: same guarded update + COD flip, atomic.
CREATE OR REPLACE FUNCTION public.deliver_order(
  p_order_id UUID,
  p_rider_id UUID,
  p_rider_earning NUMERIC
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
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
    AND order_status = 'out_for_delivery';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found or not eligible for delivery';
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
