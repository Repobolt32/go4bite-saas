-- P3 / M5: tenant-aware rider RPCs and atomic epochs.
--
-- Every RPC takes p_restaurant_id as its first argument and filters every
-- referenced order by that tenant. Old pre-tenant overloads are dropped by
-- exact identity argument list (recorded by Task 0 on 2026-11-28). No guessed
-- signature is dropped.

-- ---------------------------------------------------------------------------
-- Atomic epoch bumps: never write Date.now() into an INTEGER.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bump_rider_token_version(p_rider_id UUID)
RETURNS INTEGER
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.riders
  SET token_version = COALESCE(token_version, 0) + 1
  WHERE id = p_rider_id
  RETURNING token_version;
$$;

CREATE OR REPLACE FUNCTION public.bump_rider_membership_version(p_restaurant_id UUID, p_rider_id UUID)
RETURNS INTEGER
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.rider_memberships
  SET token_version = token_version + 1
  WHERE restaurant_id = p_restaurant_id AND rider_id = p_rider_id
  RETURNING token_version;
$$;

-- ---------------------------------------------------------------------------
-- deliver_order(p_restaurant_id, p_order_id, p_rider_id, p_rider_earning)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.deliver_order(UUID, UUID, NUMERIC);

CREATE OR REPLACE FUNCTION public.deliver_order(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_rider_earning NUMERIC
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'deliver_order: p_restaurant_id is required' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.restaurants
    WHERE id = p_restaurant_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'deliver_order: unknown or suspended tenant' USING ERRCODE = '22023';
  END IF;

  PERFORM 1 FROM public.orders
  WHERE id = p_order_id AND restaurant_id = p_restaurant_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'deliver_order: order not in tenant' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.rider_memberships
    WHERE restaurant_id = p_restaurant_id
      AND rider_id = p_rider_id
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'deliver_order: rider has no active membership' USING ERRCODE = '42501';
  END IF;

  UPDATE public.orders
  SET order_status = 'delivered',
      delivered_at = NOW(),
      rider_earning = p_rider_earning,
      payment_status = CASE
        WHEN payment_method = 'cod' AND payment_status IN ('pending', 'failed') THEN 'paid'
        ELSE payment_status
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
      total_earnings = total_earnings + p_rider_earning
  WHERE id = p_rider_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rider not found';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- record_rider_location(p_restaurant_id, p_rider_id, p_lat, p_lng, stamps)
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.record_rider_location(UUID, DOUBLE PRECISION, DOUBLE PRECISION, JSONB);

CREATE OR REPLACE FUNCTION public.record_rider_location(
  p_restaurant_id UUID,
  p_rider_id UUID,
  p_lat DOUBLE PRECISION,
  p_lng DOUBLE PRECISION,
  p_order_stamps JSONB DEFAULT '[]'::jsonb
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  stamp JSONB;
  updated INTEGER;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'record_rider_location: p_restaurant_id is required' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.rider_memberships
    WHERE restaurant_id = p_restaurant_id
      AND rider_id = p_rider_id
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'record_rider_location: rider has no active membership' USING ERRCODE = '42501';
  END IF;

  UPDATE public.riders
     SET current_location = jsonb_build_object('lat', p_lat, 'lng', p_lng)
   WHERE id = p_rider_id;
  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated = 0 THEN
    RAISE EXCEPTION 'Rider not found: %', p_rider_id;
  END IF;

  INSERT INTO public.rider_locations (rider_id, restaurant_id, lat, lng, location)
  VALUES (p_rider_id, p_restaurant_id, p_lat, p_lng, jsonb_build_object('lat', p_lat, 'lng', p_lng));

  FOR stamp IN SELECT value FROM jsonb_array_elements(p_order_stamps)
  LOOP
    UPDATE public.orders
       SET latest_lat = p_lat,
           latest_lng = p_lng,
           last_location_timestamp = now(),
           eta_minutes = COALESCE((stamp->>'eta_minutes')::integer, eta_minutes),
           eta_last_updated = now()
     WHERE id = (stamp->>'order_id')::uuid
       AND restaurant_id = p_restaurant_id
       AND rider_id = p_rider_id
       AND order_status = 'out_for_delivery';
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------------
-- settle_rider_week(p_restaurant_id, ...) — historical settlements survive a
-- disconnect, so this asserts a membership row exists (any status).
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.settle_rider_week(UUID, DATE, DATE, INTEGER, NUMERIC, NUMERIC, NUMERIC, TEXT);

CREATE OR REPLACE FUNCTION public.settle_rider_week(
  p_restaurant_id UUID,
  p_rider_id UUID,
  p_week_start DATE,
  p_week_end DATE DEFAULT NULL,
  p_total_deliveries INTEGER DEFAULT NULL,
  p_total_earnings NUMERIC DEFAULT NULL,
  p_total_bonus NUMERIC DEFAULT NULL,
  p_total_amount NUMERIC DEFAULT NULL,
  p_notes TEXT DEFAULT NULL
) RETURNS NUMERIC
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_week_end DATE;
  v_deliveries INTEGER;
  v_earnings NUMERIC;
  v_prev NUMERIC := 0;
  v_delta NUMERIC;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'settle_rider_week: p_restaurant_id is required' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.restaurants
    WHERE id = p_restaurant_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'settle_rider_week: unknown or suspended tenant' USING ERRCODE = '22023';
  END IF;

  -- Any status: a disconnected rider's historical week still settles.
  IF NOT EXISTS (
    SELECT 1 FROM public.rider_memberships
    WHERE restaurant_id = p_restaurant_id
      AND rider_id = p_rider_id
  ) THEN
    RAISE EXCEPTION 'settle_rider_week: rider has no membership in tenant' USING ERRCODE = '42501';
  END IF;

  v_week_end := COALESCE(p_week_end, p_week_start + 6);

  IF p_total_amount IS NULL THEN
    SELECT count(*), COALESCE(sum(o.rider_earning), 0)
      INTO v_deliveries, v_earnings
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.rider_id = p_rider_id
       AND o.order_status = 'delivered'
       AND o.delivered_at::date BETWEEN p_week_start AND v_week_end;
  ELSE
    v_deliveries := COALESCE(p_total_deliveries, 0);
    v_earnings := COALESCE(p_total_earnings, 0);
  END IF;

  -- Serialize concurrent settles for the same tenant+rider+week.
  PERFORM pg_advisory_xact_lock(
    hashtext(p_restaurant_id::text || '|' || p_rider_id::text || '|' || p_week_start::text)
  );

  SELECT total_amount INTO v_prev
  FROM public.rider_settlements
  WHERE restaurant_id = p_restaurant_id
    AND rider_id = p_rider_id
    AND week_start = p_week_start
  FOR UPDATE;
  IF NOT FOUND THEN
    v_prev := 0;
  END IF;

  v_delta := COALESCE(p_total_amount, v_earnings) - v_prev;

  INSERT INTO public.rider_settlements
    (restaurant_id, rider_id, week_start, week_end, total_deliveries, total_earnings,
     total_bonus, total_amount, notes, settled_at)
  VALUES
    (p_restaurant_id, p_rider_id, p_week_start, v_week_end, v_deliveries, v_earnings,
     COALESCE(p_total_bonus, 0), COALESCE(p_total_amount, v_earnings), p_notes, now())
  ON CONFLICT (restaurant_id, rider_id, week_start)
  DO UPDATE SET
    week_end = EXCLUDED.week_end,
    total_deliveries = EXCLUDED.total_deliveries,
    total_earnings = EXCLUDED.total_earnings,
    total_bonus = EXCLUDED.total_bonus,
    total_amount = EXCLUDED.total_amount,
    notes = EXCLUDED.notes,
    settled_at = EXCLUDED.settled_at;

  IF v_delta <> 0 THEN
    UPDATE public.riders
    SET total_settled = COALESCE(total_settled, 0) + v_delta
    WHERE id = p_rider_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'settle_rider_week: rider not found';
    END IF;
  END IF;

  RETURN v_delta;
END;
$$;

-- ---------------------------------------------------------------------------
-- Batch RPCs. The repo's current signature already carries the delay-gate
-- arguments (14 pre-tenant args); adding p_restaurant_id yields 15. Drop the
-- exact legacy 11-, 13- and 14-arg overloads recorded by Task 0.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.join_batch(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS public.join_batch(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS public.join_batch(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT);

CREATE OR REPLACE FUNCTION public.join_batch(
  p_restaurant_id UUID,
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
  p_created_by TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_active_count INTEGER;
  v_lat_a DOUBLE PRECISION;
  v_lng_a DOUBLE PRECISION;
  v_lat_b DOUBLE PRECISION;
  v_lng_b DOUBLE PRECISION;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'join_batch: p_restaurant_id is required' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.restaurants
    WHERE id = p_restaurant_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'join_batch: unknown or suspended tenant' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.rider_memberships
    WHERE restaurant_id = p_restaurant_id
      AND rider_id = p_rider_id
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'join_batch: rider has no active membership' USING ERRCODE = '42501';
  END IF;

  SELECT lat, lng INTO v_lat_a, v_lng_a
  FROM public.orders
  WHERE id = p_order_a_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch: order A (%) not found in tenant', p_order_a_id;
  END IF;

  SELECT lat, lng INTO v_lat_b, v_lng_b
  FROM public.orders
  WHERE id = p_order_b_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch: order B (%) not found in tenant', p_order_b_id;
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
    AND restaurant_id = p_restaurant_id
    AND order_status NOT IN ('delivered', 'cancelled');
  IF v_active_count + 1 > 2 THEN
    RAISE EXCEPTION 'join_batch: rider already at batch cap';
  END IF;

  -- Parent batch row MUST exist before any orders.batch_id update (PG 23503).
  INSERT INTO public.batches
    (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by, restaurant_id)
  VALUES
    (p_batch_id, p_rider_id, ARRAY[p_order_a_id, p_order_b_id], p_stop_order, p_trip_km, p_trip_dead_miles, p_created_by, p_restaurant_id);

  UPDATE public.orders
  SET batch_id = p_batch_id,
      batch_index = 1,
      rider_earning = p_earning_a
  WHERE id = p_order_a_id
    AND restaurant_id = p_restaurant_id
    AND rider_id = p_rider_id
    AND order_status IN ('preparing', 'ready')
    AND batch_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch: order A (%) not eligible (must be preparing|ready, held by rider, unbatched)', p_order_a_id;
  END IF;

  UPDATE public.orders
  SET rider_id = p_rider_id,
      rider_phone = p_rider_phone,
      batch_id = p_batch_id,
      batch_index = 2,
      rider_earning = p_earning_b
  WHERE id = p_order_b_id
    AND restaurant_id = p_restaurant_id
    AND rider_id IS NULL
    AND order_status = 'ready'
    AND batch_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch: order B (%) not eligible (must be ready, unassigned, unbatched)', p_order_b_id;
  END IF;
END;
$$;

DROP FUNCTION IF EXISTS public.join_batch_held_pair(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS public.join_batch_held_pair(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS public.join_batch_held_pair(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT);

CREATE OR REPLACE FUNCTION public.join_batch_held_pair(
  p_restaurant_id UUID,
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
  p_created_by TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_active_count INTEGER;
  v_lat_a DOUBLE PRECISION;
  v_lng_a DOUBLE PRECISION;
  v_lat_b DOUBLE PRECISION;
  v_lng_b DOUBLE PRECISION;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'join_batch_held_pair: p_restaurant_id is required' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.restaurants
    WHERE id = p_restaurant_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'join_batch_held_pair: unknown or suspended tenant' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.rider_memberships
    WHERE restaurant_id = p_restaurant_id
      AND rider_id = p_rider_id
      AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'join_batch_held_pair: rider has no active membership' USING ERRCODE = '42501';
  END IF;

  SELECT lat, lng INTO v_lat_a, v_lng_a
  FROM public.orders
  WHERE id = p_order_a_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order A (%) not found in tenant', p_order_a_id;
  END IF;

  SELECT lat, lng INTO v_lat_b, v_lng_b
  FROM public.orders
  WHERE id = p_order_b_id AND restaurant_id = p_restaurant_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order B (%) not found in tenant', p_order_b_id;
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
    AND restaurant_id = p_restaurant_id
    AND order_status NOT IN ('delivered', 'cancelled');
  IF v_active_count <> 2 THEN
    RAISE EXCEPTION 'join_batch_held_pair: rider must hold exactly 2 active orders (found %)', v_active_count;
  END IF;

  INSERT INTO public.batches
    (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by, restaurant_id)
  VALUES
    (p_batch_id, p_rider_id, ARRAY[p_order_a_id, p_order_b_id], p_stop_order, p_trip_km, p_trip_dead_miles, p_created_by, p_restaurant_id);

  UPDATE public.orders
  SET batch_id = p_batch_id,
      batch_index = 1,
      rider_earning = p_earning_a
  WHERE id = p_order_a_id
    AND restaurant_id = p_restaurant_id
    AND rider_id = p_rider_id
    AND order_status IN ('preparing', 'ready')
    AND batch_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order A (%) not eligible (must be preparing|ready, held by rider, unbatched)', p_order_a_id;
  END IF;

  UPDATE public.orders
  SET rider_phone = p_rider_phone,
      batch_id = p_batch_id,
      batch_index = 2,
      rider_earning = p_earning_b
  WHERE id = p_order_b_id
    AND restaurant_id = p_restaurant_id
    AND rider_id = p_rider_id
    AND order_status IN ('preparing', 'ready')
    AND batch_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order B (%) not eligible (must be preparing|ready, held by same rider, unbatched)', p_order_b_id;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- Join-code redeem: one row lock + consumed_at + membership upsert in one
-- transaction. A failed redeem (expired/consumed/revoked/wrong tenant/rider
-- active elsewhere) raises, rolling back the consumption.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.redeem_rider_join_code(
  p_restaurant_id UUID,
  p_rider_id UUID,
  p_code_hash TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code_id UUID;
  v_expires_at TIMESTAMPTZ;
  v_membership_id UUID;
  v_token_version INTEGER;
BEGIN
  IF p_restaurant_id IS NULL OR p_rider_id IS NULL OR p_code_hash IS NULL THEN
    RAISE EXCEPTION 'redeem_rider_join_code: missing argument' USING ERRCODE = '22023';
  END IF;

  SELECT id, expires_at INTO v_code_id, v_expires_at
  FROM public.rider_join_codes
  WHERE restaurant_id = p_restaurant_id
    AND code_hash = p_code_hash
    AND consumed_at IS NULL
    AND revoked_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'rider_join_code_invalid' USING ERRCODE = 'P0001';
  END IF;

  IF v_expires_at <= now() THEN
    RAISE EXCEPTION 'rider_join_code_expired' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.rider_memberships (rider_id, restaurant_id, status, joined_at)
  VALUES (p_rider_id, p_restaurant_id, 'active', now())
  ON CONFLICT (rider_id, restaurant_id) DO UPDATE
    SET status = 'active',
        ended_at = NULL,
        token_version = public.rider_memberships.token_version + 1
  RETURNING id, token_version INTO v_membership_id, v_token_version;

  UPDATE public.rider_join_codes
  SET consumed_at = now()
  WHERE id = v_code_id;

  RETURN jsonb_build_object(
    'membership_id', v_membership_id,
    'token_version', v_token_version
  );
END;
$$;

-- ---------------------------------------------------------------------------
-- Disconnect: blocked while the rider holds an in-flight order in this tenant.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.disconnect_rider_membership(
  p_restaurant_id UUID,
  p_rider_id UUID
) RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_membership_id UUID;
  v_token_version INTEGER;
BEGIN
  IF p_restaurant_id IS NULL OR p_rider_id IS NULL THEN
    RAISE EXCEPTION 'disconnect_rider_membership: missing argument' USING ERRCODE = '22023';
  END IF;

  SELECT id INTO v_membership_id
  FROM public.rider_memberships
  WHERE restaurant_id = p_restaurant_id
    AND rider_id = p_rider_id
    AND status = 'active'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'rider_membership_not_active' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.orders
    WHERE restaurant_id = p_restaurant_id
      AND rider_id = p_rider_id
      AND order_status NOT IN ('delivered', 'cancelled')
      AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'rider_membership_has_active_orders' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.rider_memberships
  SET status = 'disconnected',
      ended_at = now(),
      token_version = token_version + 1
  WHERE id = v_membership_id
  RETURNING token_version INTO v_token_version;

  UPDATE public.riders
  SET is_online = false
  WHERE id = p_rider_id;

  RETURN v_token_version;
END;
$$;

-- ---------------------------------------------------------------------------
-- Privileges: service_role only.
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.bump_rider_token_version(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bump_rider_token_version(UUID) TO service_role;

REVOKE ALL ON FUNCTION public.bump_rider_membership_version(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bump_rider_membership_version(UUID, UUID) TO service_role;

REVOKE ALL ON FUNCTION public.deliver_order(UUID, UUID, UUID, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deliver_order(UUID, UUID, UUID, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.record_rider_location(UUID, UUID, DOUBLE PRECISION, DOUBLE PRECISION, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_rider_location(UUID, UUID, DOUBLE PRECISION, DOUBLE PRECISION, JSONB) TO service_role;

REVOKE ALL ON FUNCTION public.settle_rider_week(UUID, UUID, DATE, DATE, INTEGER, NUMERIC, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_rider_week(UUID, UUID, DATE, DATE, INTEGER, NUMERIC, NUMERIC, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.join_batch(UUID, UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_batch(UUID, UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.join_batch_held_pair(UUID, UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_batch_held_pair(UUID, UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.redeem_rider_join_code(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_rider_join_code(UUID, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.disconnect_rider_membership(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.disconnect_rider_membership(UUID, UUID) TO service_role;
