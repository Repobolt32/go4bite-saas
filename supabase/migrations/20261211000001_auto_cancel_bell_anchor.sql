-- Migration: 20261211000001_auto_cancel_bell_anchor.sql
-- S1-08: auto-cancel anchors on the bell, not on creation time.
--
--   * An unaccepted `confirmed` order auto-cancels once the bell has rung out:
--     COALESCE(paid_at, created_at) + 30 seconds release + 5 minutes. `paid_at`
--     is the release anchor for online orders; COD falls back to created_at.
--     The window is fixed at five minutes in v1.
--   * `accepted_at IS NULL` guard: an order the owner accepted (or rejected) is
--     never cancelled by the bell path.
--   * `cancelled_by = 'auto'`, stage 0, zero fee, and the full order total as
--     the refund amount for paid online orders; payment_status becomes
--     requires_refund (paid) or failed (unpaid / COD).
--   * Abandoned unpaid online `created` orders keep their cleanup at a fixed
--     five minutes.
--   * Stale accepted, unassigned preparing/ready orders keep the prep-deadline
--     rule and remain full refunds with no fee (owner-caused).
--   * `restaurant_settings_v2.auto_reject_minutes` stops being a runtime input;
--     the column stays for a future setting. No column drop, no data rewrite.
--
-- Restaurant-neutral: every predicate is per-row; no tenant is special-cased.

CREATE OR REPLACE FUNCTION public.auto_reject_expired_orders()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- 1. Unaccepted confirmed orders: the bell rang out.
  -- Release window (30 s) + accept window (5 min) from the payment/creation
  -- anchor, exactly as the owner bell counts it. Stage 0 = never accepted.
  UPDATE public.orders o
  SET order_status = 'cancelled',
      cancelled_by = 'auto',
      payment_status = CASE
        WHEN o.payment_status = 'paid' THEN 'requires_refund'
        ELSE 'failed'
      END,
      cancellation_stage = 0,
      cancellation_fee_amount = 0,
      cancellation_refund_amount = CASE
        WHEN o.payment_status = 'paid' THEN ROUND(COALESCE(o.total_amount, 0)::NUMERIC, 2)
        ELSE o.cancellation_refund_amount
      END
  WHERE o.order_status = 'confirmed'
    AND o.accepted_at IS NULL
    AND COALESCE(o.paid_at, o.created_at) < (now() - INTERVAL '5 minutes 30 seconds');

  -- 2. Abandoned unpaid online checkout orders (never confirmed, never paid).
  -- Fixed five minutes; no money moved, so no refund.
  UPDATE public.orders o
  SET order_status = 'cancelled',
      cancelled_by = 'auto',
      payment_status = 'failed',
      cancellation_fee_amount = 0
  WHERE o.order_status = 'created'
    AND o.payment_status = 'pending'
    AND o.payment_method = 'online'
    AND o.created_at < (now() - INTERVAL '5 minutes');

  -- 3. Stale accepted but unassigned preparing or ready orders.
  -- Prep deadline + 15 minutes grace (created_at + 45 minutes fallback).
  -- Cooking already started => stage 1; owner-caused => full refund, no fee.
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
