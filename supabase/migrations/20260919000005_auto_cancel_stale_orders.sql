-- GAP-7: Stale orders auto-cancel sweep
-- Extends auto_reject_expired_orders() to cancel unassigned orders stuck in 'preparing' or 'ready'
-- past prep_deadline + 15 minutes grace (or created_at + 45 minutes if prep_deadline is null).
-- Retains existing behavior for 'confirmed' and unpaid 'created' online orders.
-- Explicitly pins search_path to public for security definer compliance.

CREATE OR REPLACE FUNCTION public.auto_reject_expired_orders()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _auto_reject_minutes INTEGER;
BEGIN
  SELECT auto_reject_minutes INTO _auto_reject_minutes
  FROM public.restaurant_settings WHERE id = 1;
  
  IF _auto_reject_minutes IS NULL THEN 
    _auto_reject_minutes := 5; 
  END IF;

  -- 1. Existing behavior: confirmed orders not processed in time by the owner.
  UPDATE public.orders
  SET order_status = 'cancelled',
      cancelled_by = 'auto',
      payment_status = CASE
        WHEN payment_status = 'paid' THEN 'requires_refund'
        ELSE 'failed'
      END
  WHERE order_status = 'confirmed'
    AND created_at < (now() - (_auto_reject_minutes || ' minutes')::INTERVAL);

  -- 2. Existing behavior: abandoned unpaid online checkout orders (never confirmed, never paid).
  UPDATE public.orders
  SET order_status = 'cancelled',
      cancelled_by = 'auto',
      payment_status = 'failed'
  WHERE order_status = 'created'
    AND payment_status = 'pending'
    AND payment_method = 'online'
    AND created_at < (now() - (_auto_reject_minutes || ' minutes')::INTERVAL);

  -- 3. NEW (GAP-7): Stale unassigned preparing or ready orders.
  -- Orders past prep_deadline + 15 minutes grace (or created_at + 45 minutes if prep_deadline is NULL)
  -- that were never picked up by any rider are cancelled to prevent dead/abandoned orders from lingering.
  UPDATE public.orders
  SET order_status = 'cancelled',
      cancelled_by = 'auto',
      payment_status = CASE
        WHEN payment_status = 'paid' THEN 'requires_refund'
        ELSE 'failed'
      END
  WHERE order_status IN ('preparing', 'ready')
    AND rider_id IS NULL
    AND (
      (prep_deadline IS NOT NULL AND now() > (prep_deadline + INTERVAL '15 minutes'))
      OR
      (prep_deadline IS NULL AND created_at < (now() - INTERVAL '45 minutes'))
    );
END;
$$;
