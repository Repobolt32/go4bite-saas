-- 20260920000002_idempotency_hours_min_order_settlement.sql
-- T-006: orders.idempotency_key for server deduplication
-- T-011: restaurant_settings.min_order_amount
-- T-012: restaurant_settings.open_time, close_time
--
-- Parity-port reconciliation (2026-09-30): this migration runs AFTER
-- 20260919000008_create_order_total_guard.sql (HUNT-004 server-side total)
-- and 20260919000009_settle_rider_week.sql (HUNT-008 atomic settle) on a
-- fresh replay, so:
--   * create_order_with_items here now INCLUDES the HUNT-004 server-side
--     total recompute (union: idempotency + total guard), and
--   * the T-008 settle_rider_week redefinition was REMOVED — 0009 owns it.
-- Without these, a fresh apply would silently revert the total guard and
-- fail with "cannot change return type" on settle_rider_week.

-- 1. T-006: Add idempotency_key column to orders
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT UNIQUE;

-- 2. T-011 & T-012: Add min_order_amount, open_time, close_time to restaurant_settings
ALTER TABLE public.restaurant_settings
  ADD COLUMN IF NOT EXISTS min_order_amount NUMERIC DEFAULT 0 CHECK (min_order_amount >= 0);

ALTER TABLE public.restaurant_settings
  ADD COLUMN IF NOT EXISTS open_time TIME;

ALTER TABLE public.restaurant_settings
  ADD COLUMN IF NOT EXISTS close_time TIME;

-- 3. T-006: Update create_order_with_items to support idempotency_key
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
  v_expected NUMERIC;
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

  -- HUNT-004: server-side line total from the authoritative item payload
  -- (union with 20260919000008 — client-supplied total_amount is ignored).
  SELECT COALESCE(
    SUM((item->>'price_at_order')::numeric * COALESCE((item->>'quantity')::int, 1)),
    0
  )
  INTO v_line_sum
  FROM jsonb_array_elements(p_items) AS item;

  v_delivery_fee := COALESCE((p_order->>'delivery_fee')::numeric, 0);
  v_discount := COALESCE((p_order->>'discount_amount')::numeric, 0);
  v_expected := v_line_sum + v_delivery_fee - v_discount;

  IF v_expected < 0 THEN
    RAISE EXCEPTION 'create_order_with_items: computed total_amount is negative (%)', v_expected;
  END IF;

  BEGIN
    INSERT INTO public.orders (
      customer_name, customer_phone, delivery_address, items,
      total_amount, payment_method, payment_status, order_status, lat, lng,
      distance_km, duration_seconds, discount_amount, delivery_fee, applied_offers,
      idempotency_key
    )
    SELECT
      p_order->>'customer_name', p_order->>'customer_phone',
      p_order->>'delivery_address', (p_order->'items')::jsonb,
      v_expected, p_order->>'payment_method',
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
      NULLIF(v_idempotency_key, '')
    RETURNING id INTO v_order_id;
  EXCEPTION WHEN unique_violation THEN
    -- In case of concurrent insert race with identical idempotency_key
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

-- BUG-019 posture: keep the search_path pin even though it is in the header.
ALTER FUNCTION public.create_order_with_items(jsonb, jsonb)
  SET search_path = public;

-- Grants posture: service_role only (matches 20260913000000 intent).
REVOKE ALL ON FUNCTION public.create_order_with_items(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_with_items(jsonb, jsonb)
  TO service_role;
