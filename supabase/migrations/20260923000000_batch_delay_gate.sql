-- 20260923000000_batch_delay_gate.sql
-- Replaces the distance gate (trip_km <= distA + distB) with the DELAY gate
-- in minutes for both batch RPCs. Rule (mirrors src/lib/batch.ts):
--   batched_eta_min_stop2 <= solo_eta_min_stop2 + 10   (10 = PROMISE_BUFFER_MIN)
--   AND batched_eta_min_stop2 <= promise_min_stop2
-- where promise_min_stop2 = prep_remaining(stop2) + solo_travel(stop2) + 10.
-- The old per-distance parameters are removed from both function signatures;
-- pricing data stays in batches.trip_distance_km / trip_dead_miles (unchanged).

-- ---------------------------------------------------------------------------
-- join_batch: delay gate replaces distance gate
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
  v_leg_a DOUBLE PRECISION;
  v_lat_b DOUBLE PRECISION;
  v_lng_b DOUBLE PRECISION;
  v_leg_b DOUBLE PRECISION;
BEGIN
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

  -- DELAY GATE — mirrors isDelayBatchable (src/lib/batch.ts), PROMISE_BUFFER_MIN = 10.
  IF p_batched_eta_min_stop2 IS NULL OR p_solo_eta_min_stop2 IS NULL OR p_promise_min_stop2 IS NULL THEN
    RAISE EXCEPTION 'batch_delay_rule_failed: missing delay-gate inputs';
  END IF;
  IF p_batched_eta_min_stop2 > p_solo_eta_min_stop2 + 10 THEN
    RAISE EXCEPTION 'batch_delay_rule_failed: stop-2 delay exceeds buffer';
  END IF;
  IF p_batched_eta_min_stop2 > p_promise_min_stop2 THEN
    RAISE EXCEPTION 'batch_delay_rule_failed: stop-2 misses promise';
  END IF;

  -- Guard: rider active-count after join <= BATCH_MAX_SIZE (2, MVP).
  SELECT COUNT(*) INTO v_active_count FROM public.orders
  WHERE rider_id = p_rider_id
    AND order_status NOT IN ('delivered', 'cancelled');
  IF v_active_count + 1 > 2 THEN
    RAISE EXCEPTION 'join_batch: rider already at batch cap';
  END IF;

  -- Parent batch row MUST exist before any orders.batch_id update — the
  -- immediate FK orders_batch_id_fkey rejects the update otherwise (PG 23503).
  INSERT INTO public.batches
    (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by)
  VALUES
    (p_batch_id, p_rider_id, ARRAY[p_order_a_id, p_order_b_id], p_stop_order, p_trip_km, p_trip_dead_miles, p_created_by);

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
END;
$$;

-- ---------------------------------------------------------------------------
-- join_batch_held_pair: delay gate replaces distance gate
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
  v_leg_a DOUBLE PRECISION;
  v_lat_b DOUBLE PRECISION;
  v_lng_b DOUBLE PRECISION;
  v_leg_b DOUBLE PRECISION;
BEGIN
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

  -- DELAY GATE — mirrors isDelayBatchable (src/lib/batch.ts), PROMISE_BUFFER_MIN = 10.
  IF p_batched_eta_min_stop2 IS NULL OR p_solo_eta_min_stop2 IS NULL OR p_promise_min_stop2 IS NULL THEN
    RAISE EXCEPTION 'batch_delay_rule_failed: missing delay-gate inputs';
  END IF;
  IF p_batched_eta_min_stop2 > p_solo_eta_min_stop2 + 10 THEN
    RAISE EXCEPTION 'batch_delay_rule_failed: stop-2 delay exceeds buffer';
  END IF;
  IF p_batched_eta_min_stop2 > p_promise_min_stop2 THEN
    RAISE EXCEPTION 'batch_delay_rule_failed: stop-2 misses promise';
  END IF;

  -- Cap assertion: both orders inside the rider's counted active set AND no
  -- third active order exists (activeCount = 2, not vacuous <= 2).
  SELECT COUNT(*) INTO v_active_count FROM public.orders
  WHERE rider_id = p_rider_id
    AND order_status NOT IN ('delivered', 'cancelled');
  IF v_active_count <> 2 THEN
    RAISE EXCEPTION 'join_batch_held_pair: rider must hold exactly 2 active orders (found %)', v_active_count;
  END IF;

  -- Parent batch row MUST exist before any orders.batch_id update (PG 23503).
  INSERT INTO public.batches
    (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by)
  VALUES
    (p_batch_id, p_rider_id, ARRAY[p_order_a_id, p_order_b_id], p_stop_order, p_trip_km, p_trip_dead_miles, p_created_by);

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

  -- B: same-rider held pair — B must ALSO be held by the target rider.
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
END;
$$;

-- CREATE OR REPLACE only matches an identical argument list. The prior
-- overloads (11-arg geometry gate, 13-arg distance gate) must be dropped or
-- they stay callable alongside the new delay-gate RPCs and the live signature
-- check keeps showing the old per-distance parameters. Identity args must match
-- exactly: the 11-arg overloads are uuid×4, text, jsonb, numeric×4, text.
DROP FUNCTION IF EXISTS public.join_batch(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS public.join_batch(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS public.join_batch_held_pair(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS public.join_batch_held_pair(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT);

-- 20260913000000 pitfall: REVOKE ... FROM anon, authenticated alone is NOT
-- enough — anon/authenticated inherit EXECUTE via PUBLIC. Revoke PUBLIC too
-- and grant service_role (the app's caller) explicitly.
REVOKE ALL ON FUNCTION public.join_batch(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.join_batch_held_pair(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_batch(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.join_batch_held_pair(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT) TO service_role;
