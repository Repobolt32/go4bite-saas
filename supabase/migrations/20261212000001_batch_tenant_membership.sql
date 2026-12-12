-- S2-10: tenant-scoped owner batching.
--
-- Additive and restaurant-neutral. Both combine RPCs keep their existing
-- signature but now assert, inside the transaction:
--   1. both orders carry a restaurant and belong to the SAME restaurant;
--   2. the rider has an ACTIVE membership at that restaurant.
-- Eligible statuses, the two-order cap, the real two-stop route caller, and
-- the delay gate are unchanged. No bookkeeping columns, no data rewrite, and
-- no DROP — CREATE OR REPLACE preserves the existing ACL, and the explicit
-- REVOKE below re-seals the new body against anon/authenticated.
--
-- The owner action layer asserts the path tenant and the same membership before
-- calling this RPC; this is the database backstop a stale caller cannot skip.
--
-- The batch audit row also gains an additive `solo_eta_snapshot` JSONB so a
-- pre-dispatch cancellation can restore the survivor's pre-batch solo ETA
-- exactly. It is nullable: legacy batches simply have no snapshot.

ALTER TABLE public.batches
  ADD COLUMN IF NOT EXISTS solo_eta_snapshot JSONB;

COMMENT ON COLUMN public.batches.solo_eta_snapshot IS
  'S2-10 pre-batch solo ETA for the later stop, keyed by order id; used to restore the survivor when a pair dissolves.';

-- ---------------------------------------------------------------------------
-- 1. join_batch (held A + unassigned ready B)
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

  -- TENANT ASSERTION: a batch can only exist inside one restaurant.
  IF v_restaurant_a IS NULL OR v_restaurant_b IS NULL THEN
    RAISE EXCEPTION 'join_batch: both orders must belong to a restaurant';
  END IF;
  IF v_restaurant_a IS DISTINCT FROM v_restaurant_b THEN
    RAISE EXCEPTION 'join_batch: cannot combine orders from different restaurants (% vs %)',
      v_restaurant_a, v_restaurant_b;
  END IF;

  -- MEMBERSHIP ASSERTION: only that restaurant's active rider may be batched.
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

  -- Parent batch row MUST exist before any orders.batch_id update (PG 23503).
  INSERT INTO public.batches
    (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by, restaurant_id)
  VALUES
    (p_batch_id, p_rider_id, ARRAY[p_order_a_id, p_order_b_id], p_stop_order, p_trip_km, p_trip_dead_miles, p_created_by, v_restaurant_a);

  -- A: must be preparing|ready, held by target rider, unbatched.
  UPDATE public.orders
  SET batch_id = p_batch_id,
      batch_index = 1,
      rider_earning = p_earning_a
  WHERE id = p_order_a_id
    AND rider_id = p_rider_id
    AND order_status IN ('preparing', 'ready')
    AND batch_id IS NULL
    AND restaurant_id = v_restaurant_a;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch: order A (%) not eligible (must be preparing|ready, held by rider, unbatched)', p_order_a_id;
  END IF;

  -- B: must be ready, unassigned, unbatched, same restaurant.
  UPDATE public.orders
  SET rider_id = p_rider_id,
      rider_phone = p_rider_phone,
      batch_id = p_batch_id,
      batch_index = 2,
      rider_earning = p_earning_b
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

REVOKE ALL ON FUNCTION public.join_batch(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_batch(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 2. join_batch_held_pair (two orders the same rider already holds)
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

  -- TENANT ASSERTION: a batch can only exist inside one restaurant.
  IF v_restaurant_a IS NULL OR v_restaurant_b IS NULL THEN
    RAISE EXCEPTION 'join_batch_held_pair: both orders must belong to a restaurant';
  END IF;
  IF v_restaurant_a IS DISTINCT FROM v_restaurant_b THEN
    RAISE EXCEPTION 'join_batch_held_pair: cannot merge orders from different restaurants (% vs %)',
      v_restaurant_a, v_restaurant_b;
  END IF;

  -- MEMBERSHIP ASSERTION: only that restaurant's active rider may be batched.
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
    (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by, restaurant_id)
  VALUES
    (p_batch_id, p_rider_id, ARRAY[p_order_a_id, p_order_b_id], p_stop_order, p_trip_km, p_trip_dead_miles, p_created_by, v_restaurant_a);

  -- A: must be preparing|ready, held by target rider, unbatched.
  UPDATE public.orders
  SET batch_id = p_batch_id,
      batch_index = 1,
      rider_earning = p_earning_a
  WHERE id = p_order_a_id
    AND rider_id = p_rider_id
    AND order_status IN ('preparing', 'ready')
    AND batch_id IS NULL
    AND restaurant_id = v_restaurant_a;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order A (%) not eligible (must be preparing|ready, held by rider, unbatched)', p_order_a_id;
  END IF;

  -- B: same-rider held pair — B must ALSO be held by the target rider and same restaurant.
  UPDATE public.orders
  SET rider_phone = p_rider_phone,
      batch_id = p_batch_id,
      batch_index = 2,
      rider_earning = p_earning_b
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

REVOKE ALL ON FUNCTION public.join_batch_held_pair(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.join_batch_held_pair(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT)
  TO service_role;
