-- Migration: 20261128000001_tenant_batch_and_item_guards.sql
-- V2.9: Tenant-scope batching (batches.restaurant_id + same-tenant order checks in join_batch & join_batch_held_pair).
-- V3.10: Block post-placement UPDATE and direct DELETE on public.order_items while preserving ON DELETE CASCADE cleanup.

-- ---------------------------------------------------------------------------
-- 1. V2.9: Track owning restaurant_id on public.batches
-- ---------------------------------------------------------------------------
ALTER TABLE public.batches
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id);

CREATE INDEX IF NOT EXISTS idx_batches_restaurant_id
  ON public.batches(restaurant_id);

UPDATE public.batches b
SET restaurant_id = o.restaurant_id
FROM (
  SELECT DISTINCT ON (batch_id) batch_id, restaurant_id
  FROM public.orders
  WHERE batch_id IS NOT NULL
    AND restaurant_id IS NOT NULL
) o
WHERE b.id = o.batch_id
  AND b.restaurant_id IS NULL;

-- ---------------------------------------------------------------------------
-- 2. V2.9: Harden join_batch against cross-tenant combining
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

  IF v_restaurant_a IS DISTINCT FROM v_restaurant_b THEN
    RAISE EXCEPTION 'join_batch: cannot combine orders from different restaurants (% vs %)',
      v_restaurant_a, v_restaurant_b;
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
    AND restaurant_id IS NOT DISTINCT FROM v_restaurant_a;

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
    AND restaurant_id IS NOT DISTINCT FROM v_restaurant_a;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch: order B (%) not eligible (must be ready, unassigned, unbatched)', p_order_b_id;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. V2.9: Harden join_batch_held_pair against cross-tenant merges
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

  IF v_restaurant_a IS DISTINCT FROM v_restaurant_b THEN
    RAISE EXCEPTION 'join_batch_held_pair: cannot merge orders from different restaurants (% vs %)',
      v_restaurant_a, v_restaurant_b;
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
    AND restaurant_id IS NOT DISTINCT FROM v_restaurant_a;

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
    AND restaurant_id IS NOT DISTINCT FROM v_restaurant_a;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'join_batch_held_pair: order B (%) not eligible (must be preparing|ready, held by same rider, unbatched)', p_order_b_id;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. V3.10: Order-items post-placement immutability guard
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.guard_order_items_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'order_items: cannot modify snapshotted order items after placement';
  END IF;

  IF TG_OP = 'DELETE' THEN
    -- Block direct DELETE against an active/existing order while still allowing
    -- ON DELETE CASCADE cleanup after the parent orders row has been removed.
    IF EXISTS (SELECT 1 FROM public.orders WHERE id = OLD.order_id) THEN
      RAISE EXCEPTION 'order_items: cannot delete snapshotted order items while parent order exists';
    END IF;
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_order_items_immutable ON public.order_items;
CREATE TRIGGER trg_order_items_immutable
  BEFORE UPDATE OR DELETE ON public.order_items
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_order_items_immutable();
