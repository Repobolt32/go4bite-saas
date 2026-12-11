-- Migration: 20261210000002_cancellation_policy.sql
-- S1-05: owner cancellation policy (flat or percentage, default percentage 40).
--
-- Additive and restaurant-neutral:
--   * restaurant_settings_v2 gains the fee type. The old numeric
--     `cancellation_fee` always meant a flat rupee amount, so existing rows are
--     stamped `flat`; only rows inserted after this migration default to the
--     new `percentage` policy. The stored numbers themselves are untouched.
--   * the fee value column keeps its meaning and its new-row default becomes
--     40 so a fresh tenant starts on the 40% policy.
--   * orders gains the applied-fee audit amount written by the cancel path.
--   * auto_reject_expired_orders() is replaced so an auto-cancel (owner-caused)
--     is a full refund with no fee. Ticket S1-08 owns fee tiers for auto paths.
-- No table/column drops and no destructive data rewrite.

-- Two-subcommand form: Postgres fills existing rows with the ADD-time default
-- (`flat`) and applies the later SET DEFAULT (`percentage`) to future inserts.
ALTER TABLE public.restaurant_settings_v2
  ADD COLUMN IF NOT EXISTS cancellation_fee_type TEXT NOT NULL DEFAULT 'flat',
  ALTER COLUMN cancellation_fee_type SET DEFAULT 'percentage';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'cancellation_fee_type_valid'
  ) THEN
    ALTER TABLE public.restaurant_settings_v2
      ADD CONSTRAINT cancellation_fee_type_valid
      CHECK (cancellation_fee_type IN ('flat', 'percentage'));
  END IF;
END;
$$;

-- Fresh tenants default to the 40% policy. Existing explicitly configured
-- values (including 0) are left untouched.
ALTER TABLE public.restaurant_settings_v2
  ALTER COLUMN cancellation_fee SET DEFAULT 40;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS cancellation_fee_amount NUMERIC(10,2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_cancellation_fee_amount_non_negative'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_cancellation_fee_amount_non_negative
      CHECK (cancellation_fee_amount IS NULL OR cancellation_fee_amount >= 0);
  END IF;
END;
$$;

-- Redefine the auto-reject sweep (last defined in 20261122000000) so the cron
-- path never charges the owner's flat/percentage fee: `cancelled_by = 'auto'`
-- is owner-caused, so it refunds the full paid amount and records a zero fee.
-- The 20261122000000 file is already applied and must not be edited in place.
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
      cancellation_fee_amount = 0,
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
      payment_status = 'failed',
      cancellation_fee_amount = 0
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
  -- Owner-caused: full refund, no fee.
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
      cancellation_fee_amount = 0,
      cancellation_refund_amount = CASE
        WHEN o.payment_status = 'paid' THEN ROUND(COALESCE(o.total_amount, 0)::NUMERIC, 2)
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
