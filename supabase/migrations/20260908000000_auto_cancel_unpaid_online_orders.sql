-- Auto-cancel abandoned unpaid online checkout orders.
-- Previously only 'confirmed' orders were auto-rejected after auto_reject_minutes.
-- Online orders stuck in 'created' (customer never completed payment) lingered
-- forever, cluttering admin dashboards (documented gap in security-audit-crosscheck.md).
-- Unpaid 'created' online orders older than auto_reject_minutes are now cancelled.
-- 'confirmed'-order behavior is unchanged. A late payment arriving after auto-cancel
-- is handled in app code: revive the order (auto-cancel) or flag requires_refund.

CREATE OR REPLACE FUNCTION public.auto_reject_expired_orders()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  _auto_reject_minutes INTEGER;
BEGIN
  SELECT auto_reject_minutes INTO _auto_reject_minutes
  FROM public.restaurant_settings WHERE id = 1;
  
  IF _auto_reject_minutes IS NULL THEN 
    _auto_reject_minutes := 5; 
  END IF;

  -- Existing behavior: confirmed orders not processed in time by the owner.
  UPDATE public.orders
  SET order_status = 'cancelled',
      cancelled_by = 'auto',
      payment_status = CASE
        WHEN payment_status = 'paid' THEN 'requires_refund'
        ELSE 'failed'
      END
  WHERE order_status = 'confirmed'
    AND created_at < (now() - (_auto_reject_minutes || ' minutes')::INTERVAL);

  -- NEW: abandoned unpaid online checkout orders (never confirmed, never paid).
  UPDATE public.orders
  SET order_status = 'cancelled',
      cancelled_by = 'auto',
      payment_status = 'failed'
  WHERE order_status = 'created'
    AND payment_status = 'pending'
    AND payment_method = 'online'
    AND created_at < (now() - (_auto_reject_minutes || ' minutes')::INTERVAL);
END;
$$;