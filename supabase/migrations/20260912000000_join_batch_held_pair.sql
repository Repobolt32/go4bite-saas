-- Post-hoc merge of same-rider solo pairs (B4): join_batch_held_pair RPC.
-- Spec: BATCH-NIGHTLY-PROMPT.md Phase 2b. Additive-only — does NOT alter join_batch.
--
-- TRUE SECOND GATE: takes NO geometry params. Haversine / bearing /
-- angular-diff are computed here in SQL from stored lat/lng, so a caller can
-- never talk the DB into merging an opposite-direction pair. Resto anchor is
-- NEXT_PUBLIC_RESTO_LAT/LNG (src/lib/validation.ts getRestoCoordinates).
-- Same guarded-UPDATE pattern as join_batch: guards live in the UPDATE WHERE
-- clauses; NOT FOUND → RAISE EXCEPTION (owner-owner race + startRiding race
-- fail cleanly with no partial state). Idempotent (CREATE OR REPLACE + REVOKE).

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
  -- Resto anchor (neutral placeholder; overridden by 20260914000000_batch_rpc_guards.sql via app_settings).
  c_resto_lat CONSTANT DOUBLE PRECISION := 0.0;
  c_resto_lng CONSTANT DOUBLE PRECISION := 0.0;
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
  -- Stored stop coordinates + solo legs for both orders.
  SELECT lat, lng, distance_km INTO v_lat_a, v_lng_a, v_leg_a
  FROM public.orders WHERE id = p_order_a_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order A (%) not found', p_order_a_id;
  END IF;

  SELECT lat, lng, distance_km INTO v_lat_b, v_lng_b, v_leg_b
  FROM public.orders WHERE id = p_order_b_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order B (%) not found', p_order_b_id;
  END IF;

  IF v_lat_a IS NULL OR v_lng_a IS NULL OR v_lat_b IS NULL OR v_lng_b IS NULL THEN
    RAISE EXCEPTION 'join_batch_held_pair: missing stop coordinates';
  END IF;

  -- Haversine resto → stop for both legs.
  v_dist_a := 2 * 6371 * asin(sqrt(
    pow(sin(radians(v_lat_a - c_resto_lat) / 2), 2) +
    cos(radians(c_resto_lat)) * cos(radians(v_lat_a)) *
    pow(sin(radians(v_lng_a - c_resto_lng) / 2), 2)
  ));
  v_dist_b := 2 * 6371 * asin(sqrt(
    pow(sin(radians(v_lat_b - c_resto_lat) / 2), 2) +
    cos(radians(c_resto_lat)) * cos(radians(v_lat_b)) *
    pow(sin(radians(v_lng_b - c_resto_lng) / 2), 2)
  ));

  -- Angular-diff guard (near-store bypass: a stop ≤0.3 km from resto merges freely).
  IF v_dist_a > c_near_store_km AND v_dist_b > c_near_store_km THEN
    v_bearing_a := degrees(atan2(
      sin(radians(v_lng_a - c_resto_lng)) * cos(radians(v_lat_a)),
      cos(radians(c_resto_lat)) * sin(radians(v_lat_a)) -
      sin(radians(c_resto_lat)) * cos(radians(v_lat_a)) * cos(radians(v_lng_a - c_resto_lng))
    ));
    v_bearing_b := degrees(atan2(
      sin(radians(v_lng_b - c_resto_lng)) * cos(radians(v_lat_b)),
      cos(radians(c_resto_lat)) * sin(radians(v_lat_b)) -
      sin(radians(c_resto_lat)) * cos(radians(v_lat_b)) * cos(radians(v_lng_b - c_resto_lng))
    ));
    v_diff := abs(v_bearing_a - v_bearing_b);
    -- mod() has no double-precision overload: wrap into [0, 360) manually.
    v_diff := v_diff - 360.0::double precision * floor(v_diff / 360.0::double precision);
    IF v_diff > 180 THEN
      v_diff := 360 - v_diff;
    END IF;
    IF v_diff > c_max_angular_diff THEN
      RAISE EXCEPTION 'join_batch_held_pair: direction mismatch (%° > 90°)', round(v_diff);
    END IF;
  END IF;

  -- Detour guard: trip ≤ 1.4 × longest solo leg (legs from stored distance_km).
  v_longest_leg := greatest(coalesce(v_leg_a, v_dist_a), coalesce(v_leg_b, v_dist_b));
  IF p_trip_km > c_max_detour_ratio * v_longest_leg THEN
    RAISE EXCEPTION 'join_batch_held_pair: detour guard (trip % km > 1.4x longest solo leg % km)', p_trip_km, v_longest_leg;
  END IF;

  -- Cap assertion: both orders inside the rider's counted active set AND no
  -- third active order exists (activeCount = 2, not vacuous ≤ 2).
  SELECT COUNT(*) INTO v_active_count FROM public.orders
  WHERE rider_id = p_rider_id
    AND order_status NOT IN ('delivered', 'cancelled');
  IF v_active_count <> 2 THEN
    RAISE EXCEPTION 'join_batch_held_pair: rider must hold exactly 2 active orders (found %)', v_active_count;
  END IF;

  -- A: must be preparing|ready, held by target rider, unbatched.
  UPDATE public.orders
  SET batch_id = p_batch_id,
      batch_index = 1,
      rider_earning = p_earning_a
  WHERE id = p_order_a_id
    AND rider_id = p_rider_id
    AND order_status IN ('preparing', 'ready')
    AND batch_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order A (%) not eligible (must be preparing|ready, held by rider, unbatched)', p_order_a_id;
  END IF;

  -- B: same-rider held pair — B must ALSO be held by the target rider
  -- (unlike join_batch, where B is unassigned).
  UPDATE public.orders
  SET rider_phone = p_rider_phone,
      batch_id = p_batch_id,
      batch_index = 2,
      rider_earning = p_earning_b
  WHERE id = p_order_b_id
    AND rider_id = p_rider_id
    AND order_status IN ('preparing', 'ready')
    AND batch_id IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order B (%) not eligible (must be preparing|ready, held by same rider, unbatched)', p_order_b_id;
  END IF;

  -- Audit row (identical shape to join_batch).
  INSERT INTO public.batches
    (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by)
  VALUES
    (p_batch_id, p_rider_id, ARRAY[p_order_a_id, p_order_b_id], p_stop_order, p_trip_km, p_trip_dead_miles, p_created_by);
END;
$$;

-- Functions are PUBLIC-executable by default; service_role-only like the tables.
REVOKE ALL ON FUNCTION public.join_batch_held_pair(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) FROM anon, authenticated;
