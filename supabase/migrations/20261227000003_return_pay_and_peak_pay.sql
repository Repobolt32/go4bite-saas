-- #150 (B3): Return pay toggle + peak pay settings schema, frozen order
-- components, unreachable stripping, and batch stop return-pay repricing.
--
-- 1. Adds return pay and peak pay columns + CHECK constraints to
--    public.restaurant_settings_v2 (both toggles off by default).
-- 2. Adds nullable orders.rider_return_pay and orders.rider_peak_pay.
-- 3. Updates create_order_with_items(p_order, p_items, p_restaurant_id) to
--    persist rider_return_pay and rider_peak_pay from p_order.
-- 4. Updates resolve_customer_unreachable to zero rider_return_pay and
--    rider_peak_pay while keeping rider_base_pay (or legacy rider_earning).
-- 5. Updates join_batch & join_batch_held_pair (18-arg) to accept
--    p_base_pay_a, p_return_pay_a, p_base_pay_b, p_return_pay_b and update
--    rider_earning / rider_base_pay / rider_return_pay on stops A & B while
--    preserving frozen rider_peak_pay; revokes & drops the replaced 14-arg
--    signatures and grants EXECUTE on the 18-arg signatures to service_role.

ALTER TABLE public.restaurant_settings_v2
  ADD COLUMN IF NOT EXISTS return_pay_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS return_pay_per_km INTEGER NOT NULL DEFAULT 3,
  ADD COLUMN IF NOT EXISTS peak_pay_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS peak_pay_start TEXT,
  ADD COLUMN IF NOT EXISTS peak_pay_end TEXT,
  ADD COLUMN IF NOT EXISTS peak_pay_amount INTEGER NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'restaurant_settings_v2_return_pay_valid'
  ) THEN
    ALTER TABLE public.restaurant_settings_v2
      ADD CONSTRAINT restaurant_settings_v2_return_pay_valid
      CHECK (return_pay_per_km >= 1 AND return_pay_per_km <= 1000);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'restaurant_settings_v2_peak_pay_valid'
  ) THEN
    ALTER TABLE public.restaurant_settings_v2
      ADD CONSTRAINT restaurant_settings_v2_peak_pay_valid
      CHECK (
        peak_pay_amount >= 0 AND peak_pay_amount <= 1000
        AND (
          (peak_pay_start IS NULL AND peak_pay_end IS NULL)
          OR (
            peak_pay_start ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
            AND peak_pay_end ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
            AND peak_pay_start < peak_pay_end
          )
        )
        AND (
          (
            peak_pay_enabled
            AND peak_pay_amount >= 1
            AND peak_pay_start IS NOT NULL
            AND peak_pay_end IS NOT NULL
            AND peak_pay_start < peak_pay_end
          )
          OR (
            NOT peak_pay_enabled
            AND peak_pay_amount = 0
          )
        )
      );
  END IF;
END $$;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS rider_return_pay NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS rider_peak_pay NUMERIC(10,2);

-- ---------------------------------------------------------------------------
-- create_order_with_items(p_order, p_items, p_restaurant_id)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_order_with_items(
  p_order JSONB,
  p_items JSONB,
  p_restaurant_id UUID
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order_id UUID;
  v_idempotency_key TEXT;
  v_payload_restaurant_text TEXT;
  v_payload_restaurant_id UUID;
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
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'create_order_with_items: p_restaurant_id is required';
  END IF;

  -- A tenant in the payload may agree, but it is never trusted: the server
  -- tenant above is what every inserted row gets.
  v_payload_restaurant_text := NULLIF(p_order->>'restaurant_id', '');
  IF v_payload_restaurant_text IS NOT NULL THEN
    BEGIN
      v_payload_restaurant_id := v_payload_restaurant_text::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'create_order_with_items: invalid payload restaurant_id';
    END;
    IF v_payload_restaurant_id <> p_restaurant_id THEN
      RAISE EXCEPTION 'create_order_with_items: payload restaurant_id % does not match request tenant %',
        v_payload_restaurant_id, p_restaurant_id;
    END IF;
  END IF;

  v_idempotency_key := p_order->>'idempotency_key';

  -- Fast path: return this tenant's existing order if the key already matched.
  IF v_idempotency_key IS NOT NULL AND v_idempotency_key <> '' THEN
    SELECT id INTO v_order_id
    FROM public.orders
    WHERE restaurant_id = p_restaurant_id
      AND idempotency_key = v_idempotency_key;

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
  -- lines that produce order_items and total_amount.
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
      delivery_code_required, delivery_code_hash, delivery_code_encrypted,
      whatsapp_opt_in, whatsapp_opt_in_at,
      rider_earning, rider_base_pay, rider_return_pay, rider_peak_pay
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
      p_restaurant_id,
      COALESCE((p_order->>'delivery_code_required')::boolean, false),
      NULLIF(p_order->>'delivery_code_hash', ''),
      NULLIF(p_order->>'delivery_code_encrypted', ''),
      COALESCE((p_order->>'whatsapp_opt_in')::boolean, false),
      CASE WHEN (p_order->>'whatsapp_opt_in')::boolean = true THEN now() ELSE NULL END,
      CASE
        WHEN NULLIF(p_order->>'rider_earning', '') IS NOT NULL
        THEN (p_order->>'rider_earning')::numeric
        ELSE NULL
      END,
      CASE
        WHEN NULLIF(p_order->>'rider_base_pay', '') IS NOT NULL
        THEN (p_order->>'rider_base_pay')::numeric
        ELSE NULL
      END,
      CASE
        WHEN NULLIF(p_order->>'rider_return_pay', '') IS NOT NULL
        THEN (p_order->>'rider_return_pay')::numeric
        ELSE NULL
      END,
      CASE
        WHEN NULLIF(p_order->>'rider_peak_pay', '') IS NOT NULL
        THEN (p_order->>'rider_peak_pay')::numeric
        ELSE NULL
      END
    RETURNING id INTO v_order_id;
  EXCEPTION WHEN unique_violation THEN
    -- Concurrent insert race with the same key AT THIS TENANT only.
    IF v_idempotency_key IS NOT NULL AND v_idempotency_key <> '' THEN
      SELECT id INTO v_order_id
      FROM public.orders
      WHERE restaurant_id = p_restaurant_id
        AND idempotency_key = v_idempotency_key;
      IF v_order_id IS NOT NULL THEN
        RETURN v_order_id;
      END IF;
    END IF;
    RAISE;
  END;

  INSERT INTO public.order_items (order_id, restaurant_id, menu_item_id, price_at_order, quantity)
  SELECT v_order_id,
         p_restaurant_id,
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

ALTER FUNCTION public.create_order_with_items(jsonb, jsonb, uuid)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.create_order_with_items(jsonb, jsonb, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_with_items(jsonb, jsonb, uuid)
  TO service_role;

-- ---------------------------------------------------------------------------
-- resolve_customer_unreachable: strip rider_return_pay and rider_peak_pay
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_customer_unreachable(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_actor TEXT,
  p_resolution TEXT,
  p_report_kind TEXT,
  p_note TEXT,
  p_refund_amount NUMERIC,
  p_cancellation_fee NUMERIC,
  p_clock_started_at TIMESTAMPTZ,
  p_set_prepaid_only BOOLEAN,
  p_require_report BOOLEAN
) RETURNS TABLE (
  outcome TEXT,
  report_id UUID,
  return_id UUID,
  refund_amount NUMERIC,
  rider_earning NUMERIC,
  payment_method TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_report RECORD;
  v_resolution TEXT;
  v_kind TEXT;
  v_actor TEXT;
  v_note TEXT;
  v_is_cod BOOLEAN;
  v_refund NUMERIC;
  v_fee NUMERIC;
  v_earning NUMERIC;
  v_return_id UUID;
  v_report_id UUID;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'resolve_customer_unreachable: p_restaurant_id is required';
  END IF;

  v_resolution := lower(btrim(COALESCE(p_resolution, '')));
  IF v_resolution NOT IN ('cancelled', 'owner_resolved') THEN
    RETURN QUERY SELECT 'invalid_resolution'::TEXT, NULL::UUID, NULL::UUID,
                        NULL::NUMERIC, NULL::NUMERIC, NULL::TEXT;
    RETURN;
  END IF;

  v_kind := lower(btrim(COALESCE(p_report_kind, 'unreachable')));
  IF v_kind NOT IN ('unreachable', 'refused') THEN
    v_kind := 'unreachable';
  END IF;

  v_actor := NULLIF(btrim(COALESCE(p_actor, '')), '');
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'actor_required'::TEXT, NULL::UUID, NULL::UUID,
                        NULL::NUMERIC, NULL::NUMERIC, NULL::TEXT;
    RETURN;
  END IF;

  v_note := NULLIF(btrim(COALESCE(p_note, '')), '');

  SELECT o.rider_id,
         o.order_status,
         o.payment_method,
         o.payment_status,
         o.razorpay_payment_id,
         o.delivery_fee,
         o.rider_earning,
         o.rider_base_pay,
         o.batch_id,
         o.customer_phone,
         o.customer_name,
         o.delivery_address
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, NULL::UUID,
                        NULL::NUMERIC, NULL::NUMERIC, NULL::TEXT;
    RETURN;
  END IF;

  IF v_order.order_status IS DISTINCT FROM 'out_for_delivery' THEN
    RETURN QUERY SELECT 'stale'::TEXT, NULL::UUID, NULL::UUID,
                        NULL::NUMERIC, NULL::NUMERIC, v_order.payment_method;
    RETURN;
  END IF;

  IF p_rider_id IS NOT NULL
     AND (v_order.rider_id IS DISTINCT FROM p_rider_id
          OR NOT EXISTS (
            SELECT 1 FROM public.rider_memberships m
             WHERE m.rider_id = p_rider_id
               AND m.restaurant_id = p_restaurant_id
               AND m.status = 'active'
          )) THEN
    RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, NULL::UUID,
                        NULL::NUMERIC, NULL::NUMERIC, v_order.payment_method;
    RETURN;
  END IF;

  IF p_require_report THEN
    SELECT * INTO v_report
      FROM public.order_unreachable_reports r
     WHERE r.order_id = p_order_id
       AND r.restaurant_id = p_restaurant_id
       AND r.status = 'open'
     FOR UPDATE;

    IF NOT FOUND OR v_report.reported_at IS NULL THEN
      RETURN QUERY SELECT 'no_report'::TEXT, NULL::UUID, NULL::UUID,
                          NULL::NUMERIC, NULL::NUMERIC, v_order.payment_method;
      RETURN;
    END IF;
    v_report_id := v_report.id;
    v_kind := v_report.report_kind;
  ELSE
    SELECT * INTO v_report
      FROM public.order_unreachable_reports r
     WHERE r.order_id = p_order_id
       AND r.restaurant_id = p_restaurant_id
       AND r.status = 'open'
     FOR UPDATE;
    IF FOUND THEN
      v_report_id := v_report.id;
      v_kind := v_report.report_kind;
    END IF;
  END IF;

  v_is_cod := v_order.payment_method = 'cod';
  v_refund := CASE WHEN v_is_cod THEN 0 ELSE GREATEST(0, COALESCE(p_refund_amount, 0)) END;
  v_fee := CASE WHEN v_is_cod THEN 0 ELSE GREATEST(0, COALESCE(p_cancellation_fee, 0)) END;

  v_earning := CASE
    WHEN v_order.rider_base_pay IS NOT NULL AND v_order.rider_base_pay >= 0 THEN v_order.rider_base_pay
    WHEN v_order.rider_earning IS NOT NULL AND v_order.rider_earning > 0 THEN v_order.rider_earning
    WHEN v_order.delivery_fee IS NOT NULL AND v_order.delivery_fee > 0 THEN v_order.delivery_fee
    ELSE 0
  END;

  UPDATE public.orders
     SET order_status = 'cancelled',
         cancelled_by = 'customer_unreachable',
         cancel_reason = COALESCE(
           v_note,
           CASE WHEN v_kind = 'refused' THEN 'customer_refused' ELSE 'customer_unreachable' END
         ),
         delivered_at = NULL,
         cancellation_stage = 3,
         cancellation_fee_amount = v_fee,
         cancellation_refund_amount = v_refund,
         rider_return_pay = 0,
         rider_peak_pay = 0,
         rider_earning = CASE WHEN v_earning > 0 THEN v_earning ELSE public.orders.rider_earning END,
         payment_status = CASE
           WHEN v_is_cod THEN payment_status
           WHEN v_refund > 0 AND (
             payment_status IN ('paid', 'requires_refund')
             OR (payment_status = 'pending' AND razorpay_payment_id IS NOT NULL)
           ) THEN 'requires_refund'
           ELSE payment_status
         END
   WHERE id = p_order_id
     AND restaurant_id = p_restaurant_id
     AND order_status = 'out_for_delivery';

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'stale'::TEXT, NULL::UUID, NULL::UUID,
                        NULL::NUMERIC, NULL::NUMERIC, v_order.payment_method;
    RETURN;
  END IF;

  IF v_order.rider_id IS NOT NULL THEN
    INSERT INTO public.order_returns (
      order_id, rider_id, batch_id, status, return_leg_earning,
      restaurant_id, clock_started_at
    ) VALUES (
      p_order_id, v_order.rider_id, v_order.batch_id, 'pending', 0,
      p_restaurant_id, p_clock_started_at
    )
    ON CONFLICT (order_id) DO NOTHING
    RETURNING id INTO v_return_id;

    IF v_return_id IS NULL THEN
      SELECT r.id INTO v_return_id
        FROM public.order_returns r
       WHERE r.order_id = p_order_id
         AND r.restaurant_id = p_restaurant_id
       LIMIT 1;
    END IF;
  END IF;

  IF v_report_id IS NOT NULL THEN
    UPDATE public.order_unreachable_reports
       SET status = v_resolution,
           resolved_at = now(),
           resolved_by = v_actor,
           resolution_note = COALESCE(v_note,
             CASE WHEN v_kind = 'refused' THEN 'customer_refused' ELSE 'customer_unreachable' END)
     WHERE id = v_report_id;
  ELSIF NOT p_require_report THEN
    INSERT INTO public.order_unreachable_reports (
      restaurant_id, order_id, rider_id, batch_id, batch_index,
      report_kind, status, reported_at, resolved_at, resolved_by, resolution_note
    ) VALUES (
      p_restaurant_id, p_order_id,
      COALESCE(v_order.rider_id, p_rider_id),
      v_order.batch_id, NULL,
      v_kind, v_resolution, now(), now(), v_actor,
      COALESCE(v_note,
        CASE WHEN v_kind = 'refused' THEN 'customer_refused' ELSE 'customer_unreachable' END)
    )
    RETURNING id INTO v_report_id;
  END IF;

  IF p_set_prepaid_only AND v_order.customer_phone IS NOT NULL THEN
    INSERT INTO public.customers (
      restaurant_id, phone, name, address, total_orders,
      prepaid_only, prepaid_only_at, prepaid_only_order_id, updated_at
    ) VALUES (
      p_restaurant_id, v_order.customer_phone, v_order.customer_name,
      v_order.delivery_address, 0, true, now(), p_order_id, now()
    )
    ON CONFLICT (restaurant_id, phone) DO UPDATE
    SET prepaid_only = true,
        prepaid_only_at = now(),
        prepaid_only_order_id = p_order_id,
        updated_at = now();
  END IF;

  RETURN QUERY SELECT 'cancelled'::TEXT, v_report_id, v_return_id,
                      v_refund, v_earning, v_order.payment_method;
END;
$$;

ALTER FUNCTION public.resolve_customer_unreachable(
  UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, TIMESTAMPTZ, BOOLEAN, BOOLEAN
) SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.resolve_customer_unreachable(
  UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, TIMESTAMPTZ, BOOLEAN, BOOLEAN
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_customer_unreachable(
  UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, TIMESTAMPTZ, BOOLEAN, BOOLEAN
) TO service_role;

-- ---------------------------------------------------------------------------
-- join_batch (18-arg): persist stop base/return pay, preserve frozen peak pay
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.join_batch(
  p_batch_id UUID,
  p_order_a_id UUID,
  p_order_b_id UUID,
  p_rider_id UUID,
  p_rider_phone TEXT,
  p_stop_order JSONB,
  p_earning_a NUMERIC,
  p_earning_b NUMERIC,
  p_trip_km NUMERIC,
  p_batched_eta_min_stop2 NUMERIC,
  p_solo_eta_min_stop2 NUMERIC,
  p_promise_min_stop2 NUMERIC,
  p_trip_dead_miles NUMERIC,
  p_created_by TEXT,
  p_base_pay_a NUMERIC DEFAULT NULL,
  p_return_pay_a NUMERIC DEFAULT NULL,
  p_base_pay_b NUMERIC DEFAULT NULL,
  p_return_pay_b NUMERIC DEFAULT NULL
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_active_count INTEGER;
  v_lat_a DOUBLE PRECISION;
  v_lng_a DOUBLE PRECISION;
  v_leg_a DOUBLE PRECISION;
  v_restaurant_a UUID;
  v_lat_b DOUBLE PRECISION;
  v_lng_b DOUBLE PRECISION;
  v_leg_b DOUBLE PRECISION;
  v_restaurant_b UUID;
BEGIN
  IF p_rider_id IS NULL THEN
    RAISE EXCEPTION 'join_batch: rider is required';
  END IF;

  SELECT lat, lng, distance_km, restaurant_id
  INTO v_lat_a, v_lng_a, v_leg_a, v_restaurant_a
  FROM public.orders WHERE id = p_order_a_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch: order A (%) not found', p_order_a_id;
  END IF;

  SELECT lat, lng, distance_km, restaurant_id
  INTO v_lat_b, v_lng_b, v_leg_b, v_restaurant_b
  FROM public.orders WHERE id = p_order_b_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch: order B (%) not found', p_order_b_id;
  END IF;

  IF v_restaurant_a IS NULL OR v_restaurant_b IS NULL THEN
    RAISE EXCEPTION 'join_batch: both orders must belong to a restaurant';
  END IF;
  IF v_restaurant_a IS DISTINCT FROM v_restaurant_b THEN
    RAISE EXCEPTION 'join_batch: cannot combine orders from different restaurants (% vs %)',
      v_restaurant_a, v_restaurant_b;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.rider_memberships AS m
    WHERE m.rider_id = p_rider_id
      AND m.restaurant_id = v_restaurant_a
      AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'join_batch: rider % is not an active member of restaurant %',
      p_rider_id, v_restaurant_a;
  END IF;

  IF v_lat_a IS NULL OR v_lng_a IS NULL OR v_lat_b IS NULL OR v_lng_b IS NULL THEN
    RAISE EXCEPTION 'join_batch: missing stop coordinates';
  END IF;

  IF p_batched_eta_min_stop2 IS NULL OR p_solo_eta_min_stop2 IS NULL OR p_promise_min_stop2 IS NULL THEN
    RAISE EXCEPTION 'batch_delay_rule_failed: missing delay-gate inputs';
  END IF;
  IF p_batched_eta_min_stop2 > p_solo_eta_min_stop2 + 10 THEN
    RAISE EXCEPTION 'batch_delay_rule_failed: stop-2 delay exceeds buffer';
  END IF;
  IF p_batched_eta_min_stop2 > p_promise_min_stop2 THEN
    RAISE EXCEPTION 'batch_delay_rule_failed: stop-2 misses promise';
  END IF;

  SELECT COUNT(*) INTO v_active_count FROM public.orders
  WHERE rider_id = p_rider_id
    AND order_status NOT IN ('delivered', 'cancelled');
  IF v_active_count + 1 > 2 THEN
    RAISE EXCEPTION 'join_batch: rider already at batch cap';
  END IF;

  INSERT INTO public.batches
    (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by, restaurant_id)
  VALUES
    (p_batch_id, p_rider_id, ARRAY[p_order_a_id, p_order_b_id], p_stop_order, p_trip_km, p_trip_dead_miles, p_created_by, v_restaurant_a);

  -- A: stop 1 (non-last stop). Preserves frozen rider_peak_pay.
  UPDATE public.orders
  SET batch_id = p_batch_id,
      batch_index = 1,
      rider_earning = p_earning_a,
      rider_base_pay = COALESCE(p_base_pay_a, rider_base_pay),
      rider_return_pay = COALESCE(p_return_pay_a, rider_return_pay)
  WHERE id = p_order_a_id
    AND rider_id = p_rider_id
    AND order_status IN ('preparing', 'ready')
    AND batch_id IS NULL
    AND restaurant_id = v_restaurant_a;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch: order A (%) not eligible (must be preparing|ready, held by rider, unbatched)', p_order_a_id;
  END IF;

  -- B: stop 2 (last stop). Preserves frozen rider_peak_pay.
  UPDATE public.orders
  SET rider_id = p_rider_id,
      rider_phone = p_rider_phone,
      batch_id = p_batch_id,
      batch_index = 2,
      rider_earning = p_earning_b,
      rider_base_pay = COALESCE(p_base_pay_b, rider_base_pay),
      rider_return_pay = COALESCE(p_return_pay_b, rider_return_pay)
  WHERE id = p_order_b_id
    AND rider_id IS NULL
    AND order_status = 'ready'
    AND batch_id IS NULL
    AND restaurant_id = v_restaurant_a;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch: order B (%) not eligible (must be ready, unassigned, unbatched)', p_order_b_id;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- join_batch_held_pair (18-arg): persist stop base/return pay, preserve peak
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.join_batch_held_pair(
  p_batch_id UUID,
  p_order_a_id UUID,
  p_order_b_id UUID,
  p_rider_id UUID,
  p_rider_phone TEXT,
  p_stop_order JSONB,
  p_earning_a NUMERIC,
  p_earning_b NUMERIC,
  p_trip_km NUMERIC,
  p_batched_eta_min_stop2 NUMERIC,
  p_solo_eta_min_stop2 NUMERIC,
  p_promise_min_stop2 NUMERIC,
  p_trip_dead_miles NUMERIC,
  p_created_by TEXT,
  p_base_pay_a NUMERIC DEFAULT NULL,
  p_return_pay_a NUMERIC DEFAULT NULL,
  p_base_pay_b NUMERIC DEFAULT NULL,
  p_return_pay_b NUMERIC DEFAULT NULL
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_active_count INTEGER;
  v_lat_a DOUBLE PRECISION;
  v_lng_a DOUBLE PRECISION;
  v_leg_a DOUBLE PRECISION;
  v_restaurant_a UUID;
  v_lat_b DOUBLE PRECISION;
  v_lng_b DOUBLE PRECISION;
  v_leg_b DOUBLE PRECISION;
  v_restaurant_b UUID;
BEGIN
  IF p_rider_id IS NULL THEN
    RAISE EXCEPTION 'join_batch_held_pair: rider is required';
  END IF;

  SELECT lat, lng, distance_km, restaurant_id
  INTO v_lat_a, v_lng_a, v_leg_a, v_restaurant_a
  FROM public.orders WHERE id = p_order_a_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order A (%) not found', p_order_a_id;
  END IF;

  SELECT lat, lng, distance_km, restaurant_id
  INTO v_lat_b, v_lng_b, v_leg_b, v_restaurant_b
  FROM public.orders WHERE id = p_order_b_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order B (%) not found', p_order_b_id;
  END IF;

  IF v_restaurant_a IS NULL OR v_restaurant_b IS NULL THEN
    RAISE EXCEPTION 'join_batch_held_pair: both orders must belong to a restaurant';
  END IF;
  IF v_restaurant_a IS DISTINCT FROM v_restaurant_b THEN
    RAISE EXCEPTION 'join_batch_held_pair: cannot merge orders from different restaurants (% vs %)',
      v_restaurant_a, v_restaurant_b;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.rider_memberships AS m
    WHERE m.rider_id = p_rider_id
      AND m.restaurant_id = v_restaurant_a
      AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'join_batch_held_pair: rider % is not an active member of restaurant %',
      p_rider_id, v_restaurant_a;
  END IF;

  IF v_lat_a IS NULL OR v_lng_a IS NULL OR v_lat_b IS NULL OR v_lng_b IS NULL THEN
    RAISE EXCEPTION 'join_batch_held_pair: missing stop coordinates';
  END IF;

  IF p_batched_eta_min_stop2 IS NULL OR p_solo_eta_min_stop2 IS NULL OR p_promise_min_stop2 IS NULL THEN
    RAISE EXCEPTION 'batch_delay_rule_failed: missing delay-gate inputs';
  END IF;
  IF p_batched_eta_min_stop2 > p_solo_eta_min_stop2 + 10 THEN
    RAISE EXCEPTION 'batch_delay_rule_failed: stop-2 delay exceeds buffer';
  END IF;
  IF p_batched_eta_min_stop2 > p_promise_min_stop2 THEN
    RAISE EXCEPTION 'batch_delay_rule_failed: stop-2 misses promise';
  END IF;

  SELECT COUNT(*) INTO v_active_count FROM public.orders
  WHERE rider_id = p_rider_id
    AND order_status NOT IN ('delivered', 'cancelled');
  IF v_active_count <> 2 THEN
    RAISE EXCEPTION 'join_batch_held_pair: rider must hold exactly 2 active orders (found %)', v_active_count;
  END IF;

  INSERT INTO public.batches
    (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by, restaurant_id)
  VALUES
    (p_batch_id, p_rider_id, ARRAY[p_order_a_id, p_order_b_id], p_stop_order, p_trip_km, p_trip_dead_miles, p_created_by, v_restaurant_a);

  -- A: stop 1 (non-last stop). Preserves frozen rider_peak_pay.
  UPDATE public.orders
  SET batch_id = p_batch_id,
      batch_index = 1,
      rider_earning = p_earning_a,
      rider_base_pay = COALESCE(p_base_pay_a, rider_base_pay),
      rider_return_pay = COALESCE(p_return_pay_a, rider_return_pay)
  WHERE id = p_order_a_id
    AND rider_id = p_rider_id
    AND order_status IN ('preparing', 'ready')
    AND batch_id IS NULL
    AND restaurant_id = v_restaurant_a;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order A (%) not eligible (must be preparing|ready, held by rider, unbatched)', p_order_a_id;
  END IF;

  -- B: stop 2 (last stop). Preserves frozen rider_peak_pay.
  UPDATE public.orders
  SET rider_phone = p_rider_phone,
      batch_id = p_batch_id,
      batch_index = 2,
      rider_earning = p_earning_b,
      rider_base_pay = COALESCE(p_base_pay_b, rider_base_pay),
      rider_return_pay = COALESCE(p_return_pay_b, rider_return_pay)
  WHERE id = p_order_b_id
    AND rider_id = p_rider_id
    AND order_status IN ('preparing', 'ready')
    AND batch_id IS NULL
    AND restaurant_id = v_restaurant_a;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order B (%) not eligible (must be preparing|ready, held by same rider, unbatched)', p_order_b_id;
  END IF;
END;
$$;

-- Revoke and drop replaced 14-arg signatures so PostgREST named-arg calls
-- cannot hit overload ambiguity; grant EXECUTE on 18-arg to service_role only.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'join_batch'
       AND p.pronargs = 14
  ) THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.join_batch(
      uuid, uuid, uuid, uuid, text, jsonb, numeric, numeric, numeric, numeric, numeric, numeric, numeric, text
    ) FROM PUBLIC, anon, authenticated, service_role';
    EXECUTE 'DROP FUNCTION IF EXISTS public.join_batch(
      uuid, uuid, uuid, uuid, text, jsonb, numeric, numeric, numeric, numeric, numeric, numeric, numeric, text
    )';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'join_batch_held_pair'
       AND p.pronargs = 14
  ) THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.join_batch_held_pair(
      uuid, uuid, uuid, uuid, text, jsonb, numeric, numeric, numeric, numeric, numeric, numeric, numeric, text
    ) FROM PUBLIC, anon, authenticated, service_role';
    EXECUTE 'DROP FUNCTION IF EXISTS public.join_batch_held_pair(
      uuid, uuid, uuid, uuid, text, jsonb, numeric, numeric, numeric, numeric, numeric, numeric, numeric, text
    )';
  END IF;
END;
$$;

ALTER FUNCTION public.join_batch(
  uuid, uuid, uuid, uuid, text, jsonb, numeric, numeric, numeric, numeric, numeric, numeric, numeric, text, numeric, numeric, numeric, numeric
) SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.join_batch(
  uuid, uuid, uuid, uuid, text, jsonb, numeric, numeric, numeric, numeric, numeric, numeric, numeric, text, numeric, numeric, numeric, numeric
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_batch(
  uuid, uuid, uuid, uuid, text, jsonb, numeric, numeric, numeric, numeric, numeric, numeric, numeric, text, numeric, numeric, numeric, numeric
) TO service_role;

ALTER FUNCTION public.join_batch_held_pair(
  uuid, uuid, uuid, uuid, text, jsonb, numeric, numeric, numeric, numeric, numeric, numeric, numeric, text, numeric, numeric, numeric, numeric
) SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.join_batch_held_pair(
  uuid, uuid, uuid, uuid, text, jsonb, numeric, numeric, numeric, numeric, numeric, numeric, numeric, text, numeric, numeric, numeric, numeric
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_batch_held_pair(
  uuid, uuid, uuid, uuid, text, jsonb, numeric, numeric, numeric, numeric, numeric, numeric, numeric, text, numeric, numeric, numeric, numeric
) TO service_role;
