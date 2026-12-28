-- #148 (B1): Tenant rider base pay split, frozen at placement.
--
-- 1. Adds restaurant_settings_v2.rider_base_rate_per_km (1..1000, default 12),
--    backfilled per tenant from that tenant's delivery_rate_per_km so existing
--    restaurants start with identical behaviour until an owner edits the rate.
-- 2. Adds nullable orders.rider_base_pay and nullable rider_settlements
--    breakdown columns (delivered_base_pay, delivered_return_pay,
--    delivered_peak_pay; wired to settle_rider_week in #149).
-- 3. Updates create_order_with_items to persist rider_earning and
--    rider_base_pay from p_order.
-- 4. Updates deliver_order, deliver_order_leave_at_door, and
--    resolve_customer_unreachable to prefer frozen rider_earning /
--    rider_base_pay BEFORE delivery_fee.

ALTER TABLE public.restaurant_settings_v2
  ADD COLUMN IF NOT EXISTS rider_base_rate_per_km INTEGER NOT NULL DEFAULT 12;

UPDATE public.restaurant_settings_v2
   SET rider_base_rate_per_km = delivery_rate_per_km
 WHERE delivery_rate_per_km IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'restaurant_settings_v2_rider_base_rate_per_km_valid'
  ) THEN
    ALTER TABLE public.restaurant_settings_v2
      ADD CONSTRAINT restaurant_settings_v2_rider_base_rate_per_km_valid
      CHECK (rider_base_rate_per_km >= 1 AND rider_base_rate_per_km <= 1000);
  END IF;
END $$;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS rider_base_pay NUMERIC(10,2);

ALTER TABLE public.rider_settlements
  ADD COLUMN IF NOT EXISTS delivered_base_pay NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS delivered_return_pay NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS delivered_peak_pay NUMERIC(10,2);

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
      delivery_code_required, delivery_code_hash, delivery_code_encrypted,
      whatsapp_opt_in, whatsapp_opt_in_at,
      rider_earning, rider_base_pay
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
-- deliver_order_leave_at_door: prefer frozen rider_earning before delivery_fee
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.deliver_order_leave_at_door(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_lat DOUBLE PRECISION,
  p_lng DOUBLE PRECISION
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_first_stop_status TEXT;
  v_earning NUMERIC;
  v_allowed BOOLEAN;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'deliver_order_leave_at_door: p_restaurant_id is required';
  END IF;

  SELECT o.rider_id,
         o.order_status,
         o.pickup_otp_verified_at,
         o.delivery_fee,
         o.rider_earning,
         o.batch_id,
         o.batch_index,
         o.payment_method
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_order.rider_id IS DISTINCT FROM p_rider_id
     OR v_order.order_status IS DISTINCT FROM 'out_for_delivery'
     OR v_order.pickup_otp_verified_at IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.rider_memberships m
        WHERE m.rider_id = p_rider_id
          AND m.restaurant_id = p_restaurant_id
          AND m.status = 'active'
     ) THEN
    RAISE EXCEPTION 'Order not found or delivery proof missing';
  END IF;

  IF v_order.payment_method = 'cod' THEN
    RAISE EXCEPTION 'Leave at door is prepaid only';
  END IF;

  -- Stop 2 may be delivered once stop 1 is delivered or cancelled, or while
  -- stop 1 has an open unreachable report (a cancelled stop 1 has no open report).
  IF v_order.batch_id IS NOT NULL AND COALESCE(v_order.batch_index, 0) > 1 THEN
    SELECT o.order_status INTO v_first_stop_status
      FROM public.orders o
     WHERE o.batch_id = v_order.batch_id
       AND o.restaurant_id = p_restaurant_id
       AND o.batch_index = 1
     LIMIT 1;

    IF v_first_stop_status IS NULL
       OR v_first_stop_status NOT IN ('delivered', 'cancelled')
       AND NOT EXISTS (
         SELECT 1
           FROM public.order_unreachable_reports r
           JOIN public.orders f ON f.id = r.order_id
          WHERE r.restaurant_id = p_restaurant_id
            AND r.status = 'open'
            AND r.reported_at IS NOT NULL
            AND f.batch_id = v_order.batch_id
            AND f.batch_index = 1
       ) THEN
      RAISE EXCEPTION 'Batch: deliver stop 1 first';
    END IF;
  END IF;

  SELECT
    EXISTS (
      SELECT 1 FROM public.restaurant_settings_v2 s
       WHERE s.restaurant_id = p_restaurant_id
         AND s.leave_at_door_enabled = true
    )
    OR EXISTS (
      SELECT 1 FROM public.order_unreachable_reports r
       WHERE r.order_id = p_order_id
         AND r.restaurant_id = p_restaurant_id
         AND r.status = 'open'
         AND r.reported_at IS NOT NULL
         AND r.leave_at_door_authorized_at IS NOT NULL
    )
    INTO v_allowed;

  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Leave at door is not available';
  END IF;

  v_earning := CASE
    WHEN v_order.rider_earning IS NOT NULL AND v_order.rider_earning > 0 THEN v_order.rider_earning
    WHEN v_order.delivery_fee IS NOT NULL AND v_order.delivery_fee > 0 THEN v_order.delivery_fee
    ELSE NULL
  END;

  IF v_earning IS NULL OR v_earning <= 0 THEN
    RAISE EXCEPTION 'Delivery pay unavailable';
  END IF;

  UPDATE public.orders
     SET order_status = 'delivered',
         delivered_at = now(),
         rider_earning = v_earning,
         leave_at_door_at = now(),
         leave_at_door_lat = p_lat,
         leave_at_door_lng = p_lng
   WHERE id = p_order_id
     AND restaurant_id = p_restaurant_id
     AND rider_id = p_rider_id
     AND order_status = 'out_for_delivery';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found or delivery proof missing';
  END IF;

  UPDATE public.order_unreachable_reports
     SET status = 'leave_at_door',
         resolved_at = now(),
         resolved_by = 'rider',
         resolution_note = COALESCE(resolution_note, 'leave_at_door')
   WHERE order_id = p_order_id
     AND restaurant_id = p_restaurant_id
     AND status = 'open';

  UPDATE public.riders
     SET total_deliveries = total_deliveries + 1,
         total_earnings = total_earnings + v_earning
   WHERE id = p_rider_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rider not found';
  END IF;

  -- A delivered stop 2 starts the deferred return clock for an unreachable
  -- stop 1 in the same batch.
  IF v_order.batch_id IS NOT NULL AND COALESCE(v_order.batch_index, 0) > 1 THEN
    UPDATE public.order_returns r
       SET clock_started_at = now()
      FROM public.orders o
     WHERE o.batch_id = v_order.batch_id
       AND o.restaurant_id = p_restaurant_id
       AND o.batch_index = 1
       AND o.order_status = 'cancelled'
       AND r.order_id = o.id
       AND r.restaurant_id = p_restaurant_id
       AND r.status = 'pending'
       AND r.clock_started_at IS NULL;
  END IF;
END;
$$;

ALTER FUNCTION public.deliver_order_leave_at_door(UUID, UUID, UUID, DOUBLE PRECISION, DOUBLE PRECISION)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.deliver_order_leave_at_door(UUID, UUID, UUID, DOUBLE PRECISION, DOUBLE PRECISION)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deliver_order_leave_at_door(UUID, UUID, UUID, DOUBLE PRECISION, DOUBLE PRECISION)
  TO service_role;

-- ---------------------------------------------------------------------------
-- deliver_order: prefer frozen rider_earning before delivery_fee
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.deliver_order(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_override_reason TEXT DEFAULT NULL,
  p_override_by TEXT DEFAULT NULL
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_reason TEXT;
  v_actor TEXT;
  v_has_valid_override BOOLEAN;
  v_first_stop_status TEXT;
  v_earning NUMERIC;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'deliver_order: p_restaurant_id is required';
  END IF;

  SELECT o.rider_id,
         o.order_status,
         o.pickup_otp_verified_at,
         o.delivery_code_required,
         o.delivery_code_verified_at,
         o.delivery_fee,
         o.rider_earning,
         o.batch_id,
         o.batch_index
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_order.rider_id IS DISTINCT FROM p_rider_id
     OR v_order.order_status IS DISTINCT FROM 'out_for_delivery'
     OR v_order.pickup_otp_verified_at IS NULL
     OR NOT EXISTS (
       SELECT 1
         FROM public.rider_memberships m
        WHERE m.rider_id = p_rider_id
          AND m.restaurant_id = p_restaurant_id
          AND m.status = 'active'
     ) THEN
    RAISE EXCEPTION 'Order not found or delivery proof missing';
  END IF;

  -- Batch stop order: stop 2 may be delivered when stop 1 is delivered OR
  -- cancelled, OR while stop 1 has an open customer-unreachable report for the
  -- same batch. A resolved owner cancellation closes the report, so cancelled
  -- must be allowed here; any other early stop-2 delivery is refused.
  IF v_order.batch_id IS NOT NULL AND COALESCE(v_order.batch_index, 0) > 1 THEN
    SELECT o.order_status
      INTO v_first_stop_status
      FROM public.orders o
     WHERE o.batch_id = v_order.batch_id
       AND o.restaurant_id = p_restaurant_id
       AND o.batch_index = 1
     LIMIT 1;

    IF v_first_stop_status IS NULL
       OR v_first_stop_status NOT IN ('delivered', 'cancelled')
       AND NOT EXISTS (
         SELECT 1
           FROM public.order_unreachable_reports r
           JOIN public.orders f ON f.id = r.order_id
          WHERE r.restaurant_id = p_restaurant_id
            AND r.status = 'open'
            AND r.reported_at IS NOT NULL
            AND f.batch_id = v_order.batch_id
            AND f.batch_index = 1
       ) THEN
      RAISE EXCEPTION 'Batch: deliver stop 1 first';
    END IF;
  END IF;

  v_reason := NULLIF(btrim(COALESCE(p_override_reason, '')), '');
  v_actor := NULLIF(btrim(COALESCE(p_override_by, '')), '');
  v_has_valid_override := v_reason IS NOT NULL AND char_length(v_reason) >= 3;

  IF v_has_valid_override AND v_actor IS NULL THEN
    RAISE EXCEPTION 'Override actor required';
  END IF;

  IF v_order.delivery_code_required AND v_order.delivery_code_verified_at IS NULL THEN
    IF NOT v_has_valid_override THEN
      RAISE EXCEPTION 'Delivery code required';
    END IF;
  END IF;

  v_earning := CASE
    WHEN v_order.rider_earning IS NOT NULL AND v_order.rider_earning > 0
      THEN v_order.rider_earning
    WHEN v_order.delivery_fee IS NOT NULL AND v_order.delivery_fee > 0
      THEN v_order.delivery_fee
    ELSE NULL
  END;

  IF v_earning IS NULL OR v_earning <= 0 THEN
    RAISE EXCEPTION 'Delivery pay unavailable';
  END IF;

  UPDATE public.orders
     SET order_status = 'delivered',
         delivered_at = NOW(),
         rider_earning = v_earning,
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
           WHEN v_has_valid_override THEN v_actor
           ELSE delivery_override_by
         END
   WHERE id = p_order_id
     AND restaurant_id = p_restaurant_id
     AND rider_id = p_rider_id
     AND order_status = 'out_for_delivery'
     AND pickup_otp_verified_at IS NOT NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found or delivery proof missing';
  END IF;

  UPDATE public.riders
     SET total_deliveries = total_deliveries + 1,
         total_earnings = total_earnings + v_earning
   WHERE id = p_rider_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rider not found';
  END IF;

  -- A delivered stop 2 starts the deferred return clock for an unreachable
  -- stop 1 in the same batch.
  IF v_order.batch_id IS NOT NULL AND COALESCE(v_order.batch_index, 0) > 1 THEN
    UPDATE public.order_returns r
       SET clock_started_at = now()
      FROM public.orders o
     WHERE o.batch_id = v_order.batch_id
       AND o.restaurant_id = p_restaurant_id
       AND o.batch_index = 1
       AND o.order_status = 'cancelled'
       AND r.order_id = o.id
       AND r.restaurant_id = p_restaurant_id
       AND r.status = 'pending'
       AND r.clock_started_at IS NULL;
  END IF;
END;
$$;

ALTER FUNCTION public.deliver_order(UUID, UUID, UUID, TEXT, TEXT)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.deliver_order(UUID, UUID, NUMERIC)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.deliver_order(UUID, UUID, NUMERIC, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.deliver_order(UUID, UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deliver_order(UUID, UUID, UUID, TEXT, TEXT)
  TO service_role;

-- ---------------------------------------------------------------------------
-- resolve_customer_unreachable: prefer rider_base_pay / rider_earning before delivery_fee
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
    -- Owner manual resolution can close a call-only report or create one.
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

  -- Return obligation. rider_id is NOT NULL on order_returns and stage 3
  -- always has a rider; a legacy rider-less row simply gets no return.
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
    -- Owner manual resolution when the rider's GPS could not create a report.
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
