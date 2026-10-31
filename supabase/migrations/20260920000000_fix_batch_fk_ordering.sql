-- BUG-020: join_batch / join_batch_held_pair violate orders_batch_id_fkey.
--
-- 20260917010000_wave_g_db_integrity.sql added:
--   FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE RESTRICT
-- (not deferrable). Both RPCs UPDATE public.orders SET batch_id = p_batch_id
-- BEFORE inserting the batches row, so the immediate FK check fires with:
--   ERROR 23503: insert or update on table "orders" violates foreign key
--   constraint "orders_batch_id_fkey": Key (batch_id)=(...) is not present
--   in table "batches"
-- The earlier app_settings id-cast bug (BUG-019) masked this failure.
--
-- Fix: insert the batches row first, then update both orders. The whole RPC
-- body runs in one transaction, so moving the INSERT earlier keeps the same
-- all-or-nothing behavior: any later guard failure rolls the batch row back.
-- Bodies are otherwise identical to 20260919000000 (id::text = '1' cast kept).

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
  p_trip_dead_miles NUMERIC,
  p_created_by TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_active_count INTEGER;
  v_resto_lat DOUBLE PRECISION;
  v_resto_lng DOUBLE PRECISION;
  v_lat_a DOUBLE PRECISION;
  v_lng_a DOUBLE PRECISION;
  v_leg_a DOUBLE PRECISION;
  v_lat_b DOUBLE PRECISION;
  v_lng_b DOUBLE PRECISION;
  v_leg_b DOUBLE PRECISION;
  v_dist_a DOUBLE PRECISION;
  v_dist_b DOUBLE PRECISION;
  v_bearing_a DOUBLE PRECISION;
  v_bearing_b DOUBLE PRECISION;
  v_diff DOUBLE PRECISION;
  v_longest_leg DOUBLE PRECISION;
  c_near_store_km CONSTANT DOUBLE PRECISION := 0.3;
  c_max_angular_diff CONSTANT DOUBLE PRECISION := 90;
  c_max_detour_ratio CONSTANT DOUBLE PRECISION := 1.4;
BEGIN
  -- HUNT-M04: Lock both rows in canonical ordered sequence to prevent 40P01 deadlock
  IF p_order_a_id < p_order_b_id THEN
    SELECT lat, lng, distance_km INTO v_lat_a, v_lng_a, v_leg_a
    FROM public.orders WHERE id = p_order_a_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'join_batch: order A (%) not found', p_order_a_id;
    END IF;

    SELECT lat, lng, distance_km INTO v_lat_b, v_lng_b, v_leg_b
    FROM public.orders WHERE id = p_order_b_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'join_batch: order B (%) not found', p_order_b_id;
    END IF;
  ELSE
    SELECT lat, lng, distance_km INTO v_lat_b, v_lng_b, v_leg_b
    FROM public.orders WHERE id = p_order_b_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'join_batch: order B (%) not found', p_order_b_id;
    END IF;

    SELECT lat, lng, distance_km INTO v_lat_a, v_lng_a, v_leg_a
    FROM public.orders WHERE id = p_order_a_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'join_batch: order A (%) not found', p_order_a_id;
    END IF;
  END IF;

  IF v_lat_a IS NULL OR v_lng_a IS NULL OR v_lat_b IS NULL OR v_lng_b IS NULL THEN
    RAISE EXCEPTION 'join_batch: missing stop coordinates';
  END IF;

  -- Haversine resto -> stop for both legs
  SELECT resto_lat, resto_lng INTO v_resto_lat, v_resto_lng
  FROM public.app_settings WHERE id::text = '1';
  IF NOT FOUND OR v_resto_lat IS NULL OR v_resto_lng IS NULL THEN
    RAISE EXCEPTION 'join_batch: restaurant coordinates not configured in app_settings';
  END IF;

  v_dist_a := 2 * 6371 * asin(sqrt(
    pow(sin(radians(v_lat_a - v_resto_lat) / 2), 2) +
    cos(radians(v_resto_lat)) * cos(radians(v_lat_a)) *
    pow(sin(radians(v_lng_a - v_resto_lng) / 2), 2)
  ));
  v_dist_b := 2 * 6371 * asin(sqrt(
    pow(sin(radians(v_lat_b - v_resto_lat) / 2), 2) +
    cos(radians(v_resto_lat)) * cos(radians(v_lat_b)) *
    pow(sin(radians(v_lng_b - v_resto_lng) / 2), 2)
  ));

  -- Angular-diff guard
  IF v_dist_a > c_near_store_km AND v_dist_b > c_near_store_km THEN
    v_bearing_a := degrees(atan2(
      sin(radians(v_lng_a - v_resto_lng)) * cos(radians(v_lat_a)),
      cos(radians(v_resto_lat)) * sin(radians(v_lat_a)) -
      sin(radians(v_resto_lat)) * cos(radians(v_lat_a)) * cos(radians(v_lng_a - v_resto_lng))
    ));
    v_bearing_b := degrees(atan2(
      sin(radians(v_lng_b - v_resto_lng)) * cos(radians(v_lat_b)),
      cos(radians(v_resto_lat)) * sin(radians(v_lat_b)) -
      sin(radians(v_resto_lat)) * cos(radians(v_lat_b)) * cos(radians(v_lng_b - v_resto_lng))
    ));
    v_diff := abs(v_bearing_a - v_bearing_b);
    v_diff := v_diff - 360.0::double precision * floor(v_diff / 360.0::double precision);
    IF v_diff > 180 THEN
      v_diff := 360 - v_diff;
    END IF;
    IF v_diff > c_max_angular_diff THEN
      RAISE EXCEPTION 'join_batch: direction mismatch (%° > 90°)', round(v_diff);
    END IF;
  END IF;

  -- Detour guard
  v_longest_leg := greatest(coalesce(v_leg_a, v_dist_a), coalesce(v_leg_b, v_dist_b));
  IF p_trip_km > c_max_detour_ratio * v_longest_leg THEN
    RAISE EXCEPTION 'join_batch: detour guard (trip % km > 1.4x longest solo leg % km)', p_trip_km, v_longest_leg;
  END IF;

  -- Rider active-count guard
  SELECT COUNT(*) INTO v_active_count FROM public.orders
  WHERE rider_id = p_rider_id
    AND order_status NOT IN ('delivered', 'cancelled');
  IF v_active_count + 1 > 2 THEN
    RAISE EXCEPTION 'join_batch: rider already at batch cap';
  END IF;

  -- BUG-020: batches row must exist before orders.batch_id references it.
  INSERT INTO public.batches
    (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by)
  VALUES
    (p_batch_id, p_rider_id, ARRAY[p_order_a_id, p_order_b_id], p_stop_order, p_trip_km, p_trip_dead_miles, p_created_by);

  -- Update order A
  UPDATE public.orders
  SET batch_id = p_batch_id,
      batch_index = 1,
      rider_earning = p_earning_a
  WHERE id = p_order_a_id
    AND rider_id = p_rider_id
    AND order_status IN ('preparing', 'ready')
    AND batch_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch: order A (%) not eligible', p_order_a_id;
  END IF;

  -- Update order B
  UPDATE public.orders
  SET rider_id = p_rider_id,
      rider_phone = p_rider_phone,
      batch_id = p_batch_id,
      batch_index = 2,
      rider_earning = p_earning_b
  WHERE id = p_order_b_id
    AND rider_id IS NULL
    AND order_status = 'ready'
    AND batch_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch: order B (%) not eligible', p_order_b_id;
  END IF;
END;
$$;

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
  p_trip_dead_miles NUMERIC,
  p_created_by TEXT
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_resto_lat DOUBLE PRECISION;
  v_resto_lng DOUBLE PRECISION;
  c_near_store_km CONSTANT DOUBLE PRECISION := 0.3;
  c_max_angular_diff CONSTANT DOUBLE PRECISION := 90;
  c_max_detour_ratio CONSTANT DOUBLE PRECISION := 1.4;

  v_lat_a DOUBLE PRECISION;
  v_lng_a DOUBLE PRECISION;
  v_leg_a DOUBLE PRECISION;
  v_lat_b DOUBLE PRECISION;
  v_lng_b DOUBLE PRECISION;
  v_leg_b DOUBLE PRECISION;
  v_dist_a DOUBLE PRECISION;
  v_dist_b DOUBLE PRECISION;
  v_bearing_a DOUBLE PRECISION;
  v_bearing_b DOUBLE PRECISION;
  v_diff DOUBLE PRECISION;
  v_longest_leg DOUBLE PRECISION;
  v_active_count INTEGER;
BEGIN
  SELECT resto_lat, resto_lng INTO v_resto_lat, v_resto_lng
  FROM public.app_settings WHERE id::text = '1';
  IF NOT FOUND OR v_resto_lat IS NULL OR v_resto_lng IS NULL THEN
    RAISE EXCEPTION 'join_batch_held_pair: restaurant coordinates not configured in app_settings';
  END IF;

  -- HUNT-M04: Lock both rows in canonical ordered sequence to prevent 40P01 deadlock
  IF p_order_a_id < p_order_b_id THEN
    SELECT lat, lng, distance_km INTO v_lat_a, v_lng_a, v_leg_a
    FROM public.orders WHERE id = p_order_a_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'join_batch_held_pair: order A (%) not found', p_order_a_id;
    END IF;

    SELECT lat, lng, distance_km INTO v_lat_b, v_lng_b, v_leg_b
    FROM public.orders WHERE id = p_order_b_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'join_batch_held_pair: order B (%) not found', p_order_b_id;
    END IF;
  ELSE
    SELECT lat, lng, distance_km INTO v_lat_b, v_lng_b, v_leg_b
    FROM public.orders WHERE id = p_order_b_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'join_batch_held_pair: order B (%) not found', p_order_b_id;
    END IF;

    SELECT lat, lng, distance_km INTO v_lat_a, v_lng_a, v_leg_a
    FROM public.orders WHERE id = p_order_a_id FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'join_batch_held_pair: order A (%) not found', p_order_a_id;
    END IF;
  END IF;

  IF v_lat_a IS NULL OR v_lng_a IS NULL OR v_lat_b IS NULL OR v_lng_b IS NULL THEN
    RAISE EXCEPTION 'join_batch_held_pair: missing stop coordinates';
  END IF;

  v_dist_a := 2 * 6371 * asin(sqrt(
    pow(sin(radians(v_lat_a - v_resto_lat) / 2), 2) +
    cos(radians(v_resto_lat)) * cos(radians(v_lat_a)) *
    pow(sin(radians(v_lng_a - v_resto_lng) / 2), 2)
  ));
  v_dist_b := 2 * 6371 * asin(sqrt(
    pow(sin(radians(v_lat_b - v_resto_lat) / 2), 2) +
    cos(radians(v_resto_lat)) * cos(radians(v_lat_b)) *
    pow(sin(radians(v_lng_b - v_resto_lng) / 2), 2)
  ));

  IF v_dist_a > c_near_store_km AND v_dist_b > c_near_store_km THEN
    v_bearing_a := degrees(atan2(
      sin(radians(v_lng_a - v_resto_lng)) * cos(radians(v_lat_a)),
      cos(radians(v_resto_lat)) * sin(radians(v_lat_a)) -
      sin(radians(v_resto_lat)) * cos(radians(v_lat_a)) * cos(radians(v_lng_a - v_resto_lng))
    ));
    v_bearing_b := degrees(atan2(
      sin(radians(v_lng_b - v_resto_lng)) * cos(radians(v_lat_b)),
      cos(radians(v_resto_lat)) * sin(radians(v_lat_b)) -
      sin(radians(v_resto_lat)) * cos(radians(v_lat_b)) * cos(radians(v_lng_b - v_resto_lng))
    ));
    v_diff := abs(v_bearing_a - v_bearing_b);
    v_diff := v_diff - 360.0::double precision * floor(v_diff / 360.0::double precision);
    IF v_diff > 180 THEN
      v_diff := 360 - v_diff;
    END IF;
    IF v_diff > c_max_angular_diff THEN
      RAISE EXCEPTION 'join_batch_held_pair: direction mismatch (%° > 90°)', round(v_diff);
    END IF;
  END IF;

  v_longest_leg := greatest(coalesce(v_leg_a, v_dist_a), coalesce(v_leg_b, v_dist_b));
  IF p_trip_km > c_max_detour_ratio * v_longest_leg THEN
    RAISE EXCEPTION 'join_batch_held_pair: detour guard (trip % km > 1.4x longest solo leg % km)', p_trip_km, v_longest_leg;
  END IF;

  SELECT COUNT(*) INTO v_active_count FROM public.orders
  WHERE rider_id = p_rider_id
    AND order_status NOT IN ('delivered', 'cancelled');
  IF v_active_count <> 2 THEN
    RAISE EXCEPTION 'join_batch_held_pair: rider must hold exactly 2 active orders (found %)', v_active_count;
  END IF;

  -- BUG-020: batches row must exist before orders.batch_id references it.
  INSERT INTO public.batches
    (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by)
  VALUES
    (p_batch_id, p_rider_id, ARRAY[p_order_a_id, p_order_b_id], p_stop_order, p_trip_km, p_trip_dead_miles, p_created_by);

  UPDATE public.orders
  SET batch_id = p_batch_id,
      batch_index = 1,
      rider_earning = p_earning_a
  WHERE id = p_order_a_id
    AND rider_id = p_rider_id
    AND order_status IN ('preparing', 'ready')
    AND batch_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order A (%) not eligible', p_order_a_id;
  END IF;

  UPDATE public.orders
  SET rider_id = p_rider_id,
      rider_phone = p_rider_phone,
      batch_id = p_batch_id,
      batch_index = 2,
      rider_earning = p_earning_b
  WHERE id = p_order_b_id
    AND rider_id = p_rider_id
    AND order_status IN ('preparing', 'ready')
    AND batch_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order B (%) not eligible', p_order_b_id;
  END IF;
END;
$$;

-- Re-assert the 20260913 lockdown (CREATE OR REPLACE preserves ACLs, but keep
-- the guard explicit; default EXECUTE-to-PUBLIC can only be revoked via PUBLIC).
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT oid FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('join_batch', 'join_batch_held_pair')
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.oid::regprocedure);
  END LOOP;
END;
$$;
