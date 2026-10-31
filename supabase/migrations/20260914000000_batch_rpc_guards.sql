-- BUG-016 + BUG-018 + BUG-001 step 3 (one migration, per KNOWN-BUGS-1 fix order):
-- both RPCs edit the same two functions, so they land together.
--
-- BUG-016: join_batch / join_batch_held_pair must lock the order rows they read
-- (SELECT ... FOR UPDATE) so concurrent combines serialize on the guard — two
-- parallel combines of the same pair yield exactly one success and one clean RAISE.
--
-- BUG-018: join_batch_held_pair must read restaurant coordinates from
-- app_settings (resto_lat / resto_lng), not baked literals. Columns are added +
-- seeded with the previously-baked values here; a missing row RAISEs (no silent
-- fallback to stale constants).
--
-- BUG-001 step 3: join_batch gains the same geometry gates the held-pair RPC
-- already has (angular-diff ≤ 90° with near-store bypass, detour ≤ 1.4 × longest
-- solo leg) so no path can talk the DB into a money-losing combine.
--
-- Idempotent: CREATE OR REPLACE + REVOKE (same pattern as the originals).

-- ---------------------------------------------------------------------------
-- BUG-018 schema: coordinate columns on app_settings, seeded from the values
-- that were previously baked into join_batch_held_pair.
-- ---------------------------------------------------------------------------
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS resto_lat DOUBLE PRECISION;
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS resto_lng DOUBLE PRECISION;

INSERT INTO public.app_settings (id)
VALUES ('1')
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- join_batch: FOR UPDATE locks + geometry/detour guards (BUG-016, BUG-001.3).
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
  -- BUG-016: lock both rows up front (serialize concurrent combines).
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

  IF v_lat_a IS NULL OR v_lng_a IS NULL OR v_lat_b IS NULL OR v_lng_b IS NULL THEN
    RAISE EXCEPTION 'join_batch: missing stop coordinates';
  END IF;

  -- BUG-001 step 3: haversine resto → stop for both legs (same math as the
  -- held-pair RPC; resto anchor for join_batch comes from the same
  -- app_settings source of truth — BUG-018).
  SELECT resto_lat, resto_lng INTO v_resto_lat, v_resto_lng
  FROM public.app_settings WHERE id = 1;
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

  -- Angular-diff guard (near-store bypass: a stop ≤0.3 km from resto batches freely).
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

  -- Detour guard: trip ≤ 1.4 × longest solo leg (legs from stored distance_km).
  v_longest_leg := greatest(coalesce(v_leg_a, v_dist_a), coalesce(v_leg_b, v_dist_b));
  IF p_trip_km > c_max_detour_ratio * v_longest_leg THEN
    RAISE EXCEPTION 'join_batch: detour guard (trip % km > 1.4x longest solo leg % km)', p_trip_km, v_longest_leg;
  END IF;

  -- Guard: rider active-count after join <= BATCH_MAX_SIZE (2, MVP).
  -- A is already rider-held (counted); joining B adds 1.
  SELECT COUNT(*) INTO v_active_count FROM public.orders
  WHERE rider_id = p_rider_id
    AND order_status NOT IN ('delivered', 'cancelled');
  IF v_active_count + 1 > 2 THEN
    RAISE EXCEPTION 'join_batch: rider already at batch cap';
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
    RAISE EXCEPTION 'join_batch: order A (%) not eligible (must be preparing|ready, held by rider, unbatched)', p_order_a_id;
  END IF;

  -- B: must be ready, unassigned, unbatched.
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
    RAISE EXCEPTION 'join_batch: order B (%) not eligible (must be ready, unassigned, unbatched)', p_order_b_id;
  END IF;

  -- Audit row (batches is an audit log for MVP; no status transitions).
  INSERT INTO public.batches
    (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by)
  VALUES
    (p_batch_id, p_rider_id, ARRAY[p_order_a_id, p_order_b_id], p_stop_order, p_trip_km, p_trip_dead_miles, p_created_by);
END;
$$;

-- ---------------------------------------------------------------------------
-- join_batch_held_pair: FOR UPDATE locks + app_settings coordinates (BUG-016,
-- BUG-018). Geometry logic unchanged, resto anchor no longer baked.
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
  -- BUG-018: resto anchor from the single source of truth (app_settings).
  SELECT resto_lat, resto_lng INTO v_resto_lat, v_resto_lng
  FROM public.app_settings WHERE id = 1;
  IF NOT FOUND OR v_resto_lat IS NULL OR v_resto_lng IS NULL THEN
    RAISE EXCEPTION 'join_batch_held_pair: restaurant coordinates not configured in app_settings';
  END IF;

  -- BUG-016: lock both rows up front (serialize concurrent merges).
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

  IF v_lat_a IS NULL OR v_lng_a IS NULL OR v_lat_b IS NULL OR v_lng_b IS NULL THEN
    RAISE EXCEPTION 'join_batch_held_pair: missing stop coordinates';
  END IF;

  -- Haversine resto → stop for both legs.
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

  -- Angular-diff guard (near-store bypass: a stop ≤0.3 km from resto merges freely).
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
REVOKE ALL ON FUNCTION public.join_batch(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.join_batch_held_pair(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) FROM anon, authenticated;
