-- Migration: 20261211000002_auto_cancel_preserve_refund_state.sql
-- S1-09 review fix: the auto-cancel sweep must not erase a refund flag.
--
-- 20261211000001 wrote `payment_status = CASE WHEN paid THEN requires_refund
-- ELSE failed END`, so a confirmed/preparing order already flagged
-- `requires_refund` (reconcile mismatch, late capture, lost race) or
-- `refund_processing` (a provider refund in flight) was rewritten to `failed`
-- and dropped out of the refund sweep — captured money would never be refunded.
--
-- This migration preserves in-flight refund states, keeps `refunded` closed,
-- and only assigns `failed` to orders where no money needs an action. It also
-- leaves an existing refund entitlement untouched unless the row is still
-- plainly `paid`.
--
-- Restaurant-neutral: every branch is per-row; no tenant is special-cased.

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
        WHEN o.payment_status IN ('requires_refund', 'refund_processing') THEN o.payment_status
        WHEN o.payment_status = 'refunded' THEN 'refunded'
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
        WHEN o.payment_status IN ('requires_refund', 'refund_processing') THEN o.payment_status
        WHEN o.payment_status = 'refunded' THEN 'refunded'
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
