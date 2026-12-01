-- COD orders are inserted as `confirmed`, so a short auto-reject window silently
-- cancels them (and creates refund obligations for paid online orders) before a
-- busy owner can tap Accept. Raise the default to 30 minutes and enforce a
-- 10-minute floor per tenant via restaurant_settings_v2.
--
-- Restaurant-neutral: no names, coordinates, or per-clone seeds.

ALTER TABLE public.restaurant_settings_v2
  ALTER COLUMN auto_reject_minutes SET DEFAULT 30;

UPDATE public.restaurant_settings_v2
SET auto_reject_minutes = 30,
    updated_at = now()
WHERE auto_reject_minutes IS NULL OR auto_reject_minutes < 10;

ALTER TABLE public.restaurant_settings
  ALTER COLUMN auto_reject_minutes SET DEFAULT 30;

UPDATE public.restaurant_settings
SET auto_reject_minutes = 30,
    updated_at = now()
WHERE auto_reject_minutes IS NULL OR auto_reject_minutes < 10;

CREATE OR REPLACE FUNCTION public.auto_reject_expired_orders()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- 1. Confirmed orders not processed in time by the owner.
  -- stage 0 = no cooking started — covers both the <=30 s window and orders auto-cancelled before acceptance.
  UPDATE public.orders o
  SET order_status = 'cancelled',
      cancelled_by = 'auto',
      payment_status = CASE
        WHEN o.payment_status = 'paid' THEN 'requires_refund'
        ELSE 'failed'
      END,
      cancellation_stage = CASE
        WHEN o.payment_status = 'paid' THEN 0
        ELSE o.cancellation_stage
      END,
      cancellation_refund_amount = CASE
        WHEN o.payment_status = 'paid' THEN ROUND(COALESCE(o.total_amount, 0)::NUMERIC, 2)
        ELSE o.cancellation_refund_amount
      END
  WHERE o.order_status = 'confirmed'
    AND o.created_at < (
      now() - (
        GREATEST(
          10,
          COALESCE(
            (SELECT s.auto_reject_minutes
             FROM public.restaurant_settings_v2 s
             WHERE s.restaurant_id = o.restaurant_id),
            30
          )
        ) || ' minutes'
      )::INTERVAL
    );

  -- 2. Abandoned unpaid online checkout orders (never confirmed, never paid).
  UPDATE public.orders o
  SET order_status = 'cancelled',
      cancelled_by = 'auto',
      payment_status = 'failed'
  WHERE o.order_status = 'created'
    AND o.payment_status = 'pending'
    AND o.payment_method = 'online'
    AND o.created_at < (
      now() - (
        GREATEST(
          10,
          COALESCE(
            (SELECT s.auto_reject_minutes
             FROM public.restaurant_settings_v2 s
             WHERE s.restaurant_id = o.restaurant_id),
            30
          )
        ) || ' minutes'
      )::INTERVAL
    );

  -- 3. Stale unassigned preparing or ready orders (cooking already started => stage 1).
  UPDATE public.orders o
  SET order_status = 'cancelled',
      cancelled_by = 'auto',
      payment_status = CASE
        WHEN o.payment_status = 'paid' THEN 'requires_refund'
        ELSE 'failed'
      END,
      cancellation_stage = CASE
        WHEN o.payment_status = 'paid' THEN 1
        ELSE o.cancellation_stage
      END,
      cancellation_refund_amount = CASE
        WHEN o.payment_status = 'paid' THEN GREATEST(
          0,
          ROUND(
            (
              COALESCE(o.total_amount, 0) - GREATEST(
                0,
                COALESCE(
                  (SELECT s.cancellation_fee
                   FROM public.restaurant_settings_v2 s
                   WHERE s.restaurant_id = o.restaurant_id),
                  0
                )
              )
            )::NUMERIC,
            2
          )
        )
        ELSE o.cancellation_refund_amount
      END
  WHERE o.order_status IN ('preparing', 'ready')
    AND o.rider_id IS NULL
    AND (
      (o.prep_deadline IS NOT NULL AND now() > (o.prep_deadline + INTERVAL '15 minutes'))
      OR
      (o.prep_deadline IS NULL AND o.created_at < (now() - INTERVAL '45 minutes'))
    );
END;
$$;
