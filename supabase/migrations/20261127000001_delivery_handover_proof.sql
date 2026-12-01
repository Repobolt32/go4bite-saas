-- Phase 1 (Item 4): Customer-held delivery handover proof.
-- Additive migration: columns on public.orders, verify_delivery_code RPC,
-- 5-arg deliver_order overload with atomic override + gated 3-arg delegate,
-- and create_order_with_items extension honoring app-supplied id & code fields.
-- Restaurant-neutral: no per-restaurant values.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_code_required BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS delivery_code_hash TEXT,
  ADD COLUMN IF NOT EXISTS delivery_code_encrypted TEXT,
  ADD COLUMN IF NOT EXISTS delivery_code_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivery_code_attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS delivery_code_locked_until TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'orders_delivery_code_required_check'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_delivery_code_required_check
      CHECK (
        delivery_code_required = false
        OR (delivery_code_hash IS NOT NULL AND delivery_code_encrypted IS NOT NULL)
      );
  END IF;
END $$;

REVOKE SELECT (delivery_code_hash, delivery_code_encrypted)
  ON public.orders FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.verify_delivery_code(
  p_order_id UUID,
  p_rider_id UUID,
  p_code_hash TEXT
) RETURNS TABLE (
  status TEXT,
  attempts_remaining INTEGER,
  locked_until TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_submitted TEXT;
  v_expected TEXT;
  v_next_attempts INTEGER;
  v_locked_until TIMESTAMPTZ;
BEGIN
  SELECT o.rider_id,
         o.order_status,
         o.delivery_code_required,
         o.delivery_code_hash,
         o.delivery_code_verified_at,
         o.delivery_code_attempts,
         o.delivery_code_locked_until
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_order.rider_id IS DISTINCT FROM p_rider_id
     OR v_order.order_status IS DISTINCT FROM 'out_for_delivery' THEN
    RETURN QUERY SELECT 'not_available'::TEXT, 0::INTEGER, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF NOT v_order.delivery_code_required THEN
    RETURN QUERY SELECT 'not_required'::TEXT, 0::INTEGER, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_order.delivery_code_verified_at IS NOT NULL THEN
    RETURN QUERY SELECT
      'already_verified'::TEXT,
      GREATEST(0, 5 - COALESCE(v_order.delivery_code_attempts, 0))::INTEGER,
      NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_order.delivery_code_locked_until IS NOT NULL
     AND v_order.delivery_code_locked_until > now() THEN
    RETURN QUERY SELECT 'locked'::TEXT, 0::INTEGER, v_order.delivery_code_locked_until;
    RETURN;
  END IF;

  v_submitted := lower(btrim(COALESCE(p_code_hash, '')));
  v_expected := lower(btrim(COALESCE(v_order.delivery_code_hash, '')));

  IF v_submitted <> '' AND v_submitted = v_expected THEN
    UPDATE public.orders
       SET delivery_code_verified_at = now(),
           delivery_code_attempts = 0,
           delivery_code_locked_until = NULL
     WHERE id = p_order_id;

    RETURN QUERY SELECT 'ok'::TEXT, 0::INTEGER, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_next_attempts := CASE
    WHEN v_order.delivery_code_locked_until IS NOT NULL
         AND v_order.delivery_code_locked_until <= now() THEN 1
    ELSE COALESCE(v_order.delivery_code_attempts, 0) + 1
  END;

  IF v_next_attempts >= 5 THEN
    v_locked_until := now() + interval '15 minutes';
    UPDATE public.orders
       SET delivery_code_attempts = v_next_attempts,
           delivery_code_locked_until = v_locked_until
     WHERE id = p_order_id;

    RETURN QUERY SELECT 'locked'::TEXT, 0::INTEGER, v_locked_until;
    RETURN;
  END IF;

  UPDATE public.orders
     SET delivery_code_attempts = v_next_attempts,
         delivery_code_locked_until = NULL
   WHERE id = p_order_id;

  RETURN QUERY SELECT 'invalid'::TEXT, (5 - v_next_attempts)::INTEGER, NULL::TIMESTAMPTZ;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_delivery_code(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_delivery_code(UUID, UUID, TEXT)
  TO service_role;

CREATE OR REPLACE FUNCTION public.deliver_order(
  p_order_id UUID,
  p_rider_id UUID,
  p_rider_earning NUMERIC,
  p_override_reason TEXT,
  p_override_by TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_reason TEXT;
  v_has_valid_override BOOLEAN;
BEGIN
  SELECT o.rider_id,
         o.order_status,
         o.pickup_otp_verified_at,
         o.delivery_code_required,
         o.delivery_code_verified_at
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_order.rider_id IS DISTINCT FROM p_rider_id
     OR v_order.order_status IS DISTINCT FROM 'out_for_delivery'
     OR v_order.pickup_otp_verified_at IS NULL THEN
    RAISE EXCEPTION 'Order not found or delivery proof missing';
  END IF;

  v_reason := NULLIF(btrim(COALESCE(p_override_reason, '')), '');
  v_has_valid_override := v_reason IS NOT NULL AND char_length(v_reason) >= 3;

  IF v_order.delivery_code_required AND v_order.delivery_code_verified_at IS NULL THEN
    IF NOT v_has_valid_override THEN
      RAISE EXCEPTION 'Delivery code required';
    END IF;
  END IF;

  UPDATE public.orders
  SET order_status = 'delivered',
      delivered_at = NOW(),
      rider_earning = p_rider_earning,
      payment_status = CASE
        WHEN payment_method = 'cod' AND payment_status IN ('pending', 'failed') THEN 'paid'
        ELSE payment_status
      END,
      delivery_override_at = CASE
        WHEN v_has_valid_override THEN COALESCE(delivery_override_at, NOW())
        ELSE delivery_override_at
      END,
      delivery_override_reason = CASE
        WHEN v_has_valid_override THEN v_reason
        ELSE delivery_override_reason
      END,
      delivery_override_by = CASE
        WHEN v_has_valid_override THEN NULLIF(btrim(COALESCE(p_override_by, '')), '')
        ELSE delivery_override_by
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
  PERFORM public.deliver_order(p_order_id, p_rider_id, p_rider_earning, NULL::TEXT, NULL::TEXT);
END;
$$;

REVOKE ALL ON FUNCTION public.deliver_order(UUID, UUID, NUMERIC, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deliver_order(UUID, UUID, NUMERIC, TEXT, TEXT)
  TO service_role;

REVOKE ALL ON FUNCTION public.deliver_order(UUID, UUID, NUMERIC)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deliver_order(UUID, UUID, NUMERIC)
  TO service_role;

-- Replace create_order_with_items from 20261122000002_create_order_items_snapshot_guard.sql,
-- adding app-supplied id and delivery_code_* fields while preserving all pricing/snapshot guards.
CREATE OR REPLACE FUNCTION public.create_order_with_items(
  p_order JSONB,
  p_items JSONB
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id UUID;
  v_idempotency_key TEXT;
  v_line_sum NUMERIC;
  v_delivery_fee NUMERIC;
  v_discount NUMERIC;
  v_tax NUMERIC;
  v_tax_rate NUMERIC;
  v_expected NUMERIC;
  v_idx INTEGER;
  v_snapshot_price NUMERIC;
  v_line_price NUMERIC;
  v_snapshot_qty INTEGER;
  v_line_qty INTEGER;
BEGIN
  v_idempotency_key := p_order->>'idempotency_key';

  -- Fast path: return existing order if idempotency_key matched
  IF v_idempotency_key IS NOT NULL AND v_idempotency_key <> '' THEN
    SELECT id INTO v_order_id
    FROM public.orders
    WHERE idempotency_key = v_idempotency_key;

    IF v_order_id IS NOT NULL THEN
      RETURN v_order_id;
    END IF;
  END IF;

  -- HUNT-004: server-side line total from the authoritative item payload.
  SELECT COALESCE(
    SUM((item->>'price_at_order')::numeric * COALESCE((item->>'quantity')::int, 1)),
    0
  )
  INTO v_line_sum
  FROM jsonb_array_elements(p_items) AS item;

  -- DBI-004: the display snapshot stored on the order must describe the same
  -- lines that produce order_items and total_amount. Prices are server-derived
  -- in the app, so any disagreement means the caller is not the order action.
  IF jsonb_typeof(p_order->'items') = 'array' THEN
    IF jsonb_array_length(p_order->'items') <> jsonb_array_length(p_items) THEN
      RAISE EXCEPTION 'create_order_with_items: order items do not match item lines (length % vs %)',
        jsonb_array_length(p_order->'items'), jsonb_array_length(p_items);
    END IF;

    FOR v_idx IN 0 .. jsonb_array_length(p_items) - 1 LOOP
      v_snapshot_price := COALESCE((p_order->'items'->v_idx->>'price')::numeric, 0);
      v_line_price := COALESCE((p_items->v_idx->>'price_at_order')::numeric, 0);
      v_snapshot_qty := COALESCE((p_order->'items'->v_idx->>'quantity')::int, 1);
      v_line_qty := COALESCE((p_items->v_idx->>'quantity')::int, 1);

      IF v_snapshot_price <> v_line_price OR v_snapshot_qty <> v_line_qty THEN
        RAISE EXCEPTION 'create_order_with_items: order items do not match item lines at index %', v_idx;
      END IF;
    END LOOP;
  END IF;

  v_delivery_fee := COALESCE((p_order->>'delivery_fee')::numeric, 0);
  v_discount := COALESCE((p_order->>'discount_amount')::numeric, 0);
  v_tax := COALESCE((p_order->>'tax_amount')::numeric, 0);
  v_tax_rate := COALESCE((p_order->>'tax_rate')::numeric, 0);
  v_expected := v_line_sum + v_delivery_fee - v_discount + v_tax;

  IF v_expected < 0 THEN
    RAISE EXCEPTION 'create_order_with_items: computed total_amount is negative (%)', v_expected;
  END IF;

  BEGIN
    INSERT INTO public.orders (
      id, customer_name, customer_phone, delivery_address, items,
      total_amount, tax_amount, tax_rate, payment_method, payment_status, order_status, lat, lng,
      distance_km, duration_seconds, discount_amount, delivery_fee, applied_offers,
      idempotency_key, restaurant_id,
      delivery_code_required, delivery_code_hash, delivery_code_encrypted
    )
    SELECT
      COALESCE(NULLIF(p_order->>'id', '')::UUID, gen_random_uuid()),
      p_order->>'customer_name', p_order->>'customer_phone',
      p_order->>'delivery_address', (p_order->'items')::jsonb,
      v_expected, v_tax, v_tax_rate, p_order->>'payment_method',
      p_order->>'payment_status', p_order->>'order_status',
      (p_order->>'lat')::float, (p_order->>'lng')::float,
      CASE
        WHEN p_order->>'distance_km' IS NOT NULL THEN (p_order->>'distance_km')::numeric
        ELSE NULL
      END,
      CASE
        WHEN p_order->>'duration_seconds' IS NOT NULL THEN (p_order->>'duration_seconds')::integer
        ELSE NULL
      END,
      CASE
        WHEN p_order->>'discount_amount' IS NOT NULL THEN (p_order->>'discount_amount')::numeric
        ELSE 0
      END,
      CASE
        WHEN p_order->>'delivery_fee' IS NOT NULL THEN (p_order->>'delivery_fee')::numeric
        ELSE 0
      END,
      CASE
        WHEN p_order->'applied_offers' IS NOT NULL THEN (p_order->'applied_offers')::jsonb
        ELSE NULL
      END,
      NULLIF(v_idempotency_key, ''),
      NULLIF((p_order->>'restaurant_id'), '')::uuid,
      COALESCE((p_order->>'delivery_code_required')::boolean, false),
      NULLIF(p_order->>'delivery_code_hash', ''),
      NULLIF(p_order->>'delivery_code_encrypted', '')
    RETURNING id INTO v_order_id;
  EXCEPTION WHEN unique_violation THEN
    -- Concurrent insert race with identical idempotency_key
    IF v_idempotency_key IS NOT NULL AND v_idempotency_key <> '' THEN
      SELECT id INTO v_order_id
      FROM public.orders
      WHERE idempotency_key = v_idempotency_key;
      IF v_order_id IS NOT NULL THEN
        RETURN v_order_id;
      END IF;
    END IF;
    RAISE;
  END;

  INSERT INTO public.order_items (order_id, menu_item_id, price_at_order, quantity)
  SELECT v_order_id,
         CASE
           WHEN (item->>'menu_item_id') IS NOT NULL AND (item->>'menu_item_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           THEN (item->>'menu_item_id')::uuid
           ELSE NULL
         END,
         (item->>'price_at_order')::numeric,
         (item->>'quantity')::int
  FROM jsonb_array_elements(p_items) AS item;

  RETURN v_order_id;
END;
$$;

ALTER FUNCTION public.create_order_with_items(jsonb, jsonb)
  SET search_path = public;

REVOKE ALL ON FUNCTION public.create_order_with_items(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_with_items(jsonb, jsonb)
  TO service_role;

