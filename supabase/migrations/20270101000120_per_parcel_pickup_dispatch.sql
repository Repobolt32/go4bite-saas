-- #203: per-parcel pickup verification and owner dispatch.
--
-- Tenant-adapted saas port of the final upstream consolidated bodies
-- (20261229000000_review_214_215_hardening.sql) with p_restaurant_id as the
-- first parameter. Legacy batch-wide verify_pickup_code / dispatch_pickup_order
-- stay in place until retirement.
--
-- Both RPCs lock the seed order plus any batch members in deterministic id
-- order (tenant-filtered), validate that this parcel is ready/uncollected,
-- lock the batch row, and run legacy invalid pre-pickup batch normalization
-- inside the same transaction before dispatching ONLY the requested parcel.
-- Siblings are never updated. An already-collected parcel reports idempotent
-- success with reason 'already_collected'.

CREATE OR REPLACE FUNCTION public.verify_order_pickup_code_v2(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_solo_metrics JSONB DEFAULT NULL
) RETURNS TABLE (order_id UUID, dispatched BOOLEAN, reason TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_seed_batch_id UUID;
  v_batch_id UUID;
  v_rider_id UUID;
  v_status TEXT;
  v_verified_at TIMESTAMPTZ;
  v_earliest_started_at TIMESTAMPTZ;
  v_norm RECORD;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'verify_order_pickup_code_v2: p_restaurant_id is required';
  END IF;

  -- The rider must hold an active membership at the supplied tenant. A stale
  -- or forged rider id from another tenant can never collect this parcel.
  IF NOT EXISTS (
    SELECT 1
      FROM public.rider_memberships m
     WHERE m.rider_id = p_rider_id
       AND m.restaurant_id = p_restaurant_id
       AND m.status = 'active'
  ) THEN
    RETURN QUERY SELECT p_order_id, false, 'not_assigned'::text;
    RETURN;
  END IF;

  SELECT o.batch_id
    INTO v_seed_batch_id
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id;

  PERFORM 1
    FROM public.orders o
   WHERE o.restaurant_id = p_restaurant_id
     AND (
       o.id = p_order_id
       OR (v_seed_batch_id IS NOT NULL AND o.batch_id = v_seed_batch_id)
     )
   ORDER BY o.id
   FOR UPDATE;

  SELECT o.batch_id, o.rider_id, o.order_status, o.pickup_otp_verified_at
    INTO v_batch_id, v_rider_id, v_status, v_verified_at
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT p_order_id, false, 'not_found'::text;
    RETURN;
  END IF;

  IF v_batch_id IS NOT NULL AND v_batch_id IS DISTINCT FROM v_seed_batch_id THEN
    PERFORM 1
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.batch_id = v_batch_id
     ORDER BY o.id
     FOR UPDATE;
  END IF;

  IF v_rider_id IS DISTINCT FROM p_rider_id THEN
    RETURN QUERY SELECT p_order_id, false, 'not_assigned'::text;
    RETURN;
  END IF;

  IF v_verified_at IS NOT NULL AND v_status IN ('out_for_delivery', 'delivered') THEN
    RETURN QUERY SELECT p_order_id, true, 'already_collected'::text;
    RETURN;
  END IF;

  IF v_status <> 'ready' THEN
    RETURN QUERY SELECT p_order_id, false, 'invalid_state'::text;
    RETURN;
  END IF;

  IF v_verified_at IS NOT NULL THEN
    RETURN QUERY SELECT p_order_id, false, 'conflict'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.order_pickup_codes c
     WHERE c.order_id = p_order_id
       AND c.closed_at IS NOT NULL
       AND EXISTS (
         SELECT 1
           FROM public.orders own_o
          WHERE own_o.id = c.order_id
            AND own_o.restaurant_id = p_restaurant_id
       )
  ) THEN
    RETURN QUERY SELECT p_order_id, false, 'code_closed'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.order_pickup_codes c
     WHERE c.order_id = p_order_id
       AND c.locked_until IS NOT NULL
       AND c.locked_until > db_now()
       AND EXISTS (
         SELECT 1
           FROM public.orders own_o
          WHERE own_o.id = c.order_id
            AND own_o.restaurant_id = p_restaurant_id
       )
  ) THEN
    RETURN QUERY SELECT p_order_id, false, 'code_locked'::text;
    RETURN;
  END IF;

  IF v_batch_id IS NOT NULL THEN
    PERFORM 1
      FROM public.batches b
     WHERE b.id = v_batch_id
       AND b.restaurant_id = p_restaurant_id
     FOR UPDATE;
  END IF;

  IF v_batch_id IS NOT NULL THEN
    SELECT *
      INTO v_norm
      FROM public.normalize_invalid_prepickup_batch_v2(
        p_restaurant_id, v_batch_id, p_solo_metrics, true
      );
    IF NOT COALESCE(v_norm.ok, false) THEN
      RETURN QUERY SELECT p_order_id, false, COALESCE(v_norm.reason, 'conflict'::text);
      RETURN;
    END IF;
    IF COALESCE(v_norm.normalized, false) THEN
      v_batch_id := NULL;
    END IF;
  END IF;

  SELECT MIN(o.rider_started_at)
    INTO v_earliest_started_at
    FROM public.orders o
   WHERE v_batch_id IS NOT NULL
     AND o.restaurant_id = p_restaurant_id
     AND o.batch_id = v_batch_id
     AND o.id <> p_order_id
     AND o.rider_id = p_rider_id
     AND o.rider_started_at IS NOT NULL;

  UPDATE public.orders o
     SET order_status = 'out_for_delivery',
         pickup_otp_verified_at = db_now(),
         rider_started_at = COALESCE(LEAST(o.rider_started_at, v_earliest_started_at, db_now()), db_now()),
         manual_dispatch = false,
         manual_dispatch_note = 'Rider verified pickup code'
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
     AND o.order_status = 'ready'
     AND o.pickup_otp_verified_at IS NULL;

  IF NOT FOUND THEN
    RETURN QUERY SELECT p_order_id, false, 'invalid_state'::text;
    RETURN;
  END IF;

  UPDATE public.order_pickup_codes c
     SET closed_at = db_now(),
         closed_reason = 'dispatched',
         closed_by = 'rider'
   WHERE c.order_id = p_order_id
     AND c.closed_at IS NULL
     AND EXISTS (
       SELECT 1
         FROM public.orders own_o
        WHERE own_o.id = c.order_id
          AND own_o.restaurant_id = p_restaurant_id
     );

  RETURN QUERY SELECT p_order_id, true, 'dispatched'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_order_pickup_code_v2(UUID, UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_order_pickup_code_v2(UUID, UUID, UUID, JSONB)
  TO service_role;

CREATE OR REPLACE FUNCTION public.dispatch_order_pickup_v2(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_dispatched_by TEXT DEFAULT 'owner',
  p_solo_metrics JSONB DEFAULT NULL
) RETURNS TABLE (order_id UUID, dispatched BOOLEAN, reason TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_seed_batch_id UUID;
  v_batch_id UUID;
  v_rider_id UUID;
  v_status TEXT;
  v_verified_at TIMESTAMPTZ;
  v_earliest_started_at TIMESTAMPTZ;
  v_norm RECORD;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'dispatch_order_pickup_v2: p_restaurant_id is required';
  END IF;

  SELECT o.batch_id
    INTO v_seed_batch_id
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id;

  PERFORM 1
    FROM public.orders o
   WHERE o.restaurant_id = p_restaurant_id
     AND (
       o.id = p_order_id
       OR (v_seed_batch_id IS NOT NULL AND o.batch_id = v_seed_batch_id)
     )
   ORDER BY o.id
   FOR UPDATE;

  SELECT o.batch_id, o.rider_id, o.order_status, o.pickup_otp_verified_at
    INTO v_batch_id, v_rider_id, v_status, v_verified_at
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT p_order_id, false, 'not_found'::text;
    RETURN;
  END IF;

  IF v_batch_id IS NOT NULL AND v_batch_id IS DISTINCT FROM v_seed_batch_id THEN
    PERFORM 1
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.batch_id = v_batch_id
     ORDER BY o.id
     FOR UPDATE;
  END IF;

  IF v_verified_at IS NOT NULL AND v_status IN ('out_for_delivery', 'delivered') THEN
    RETURN QUERY SELECT p_order_id, true, 'already_collected'::text;
    RETURN;
  END IF;

  IF v_status <> 'ready' THEN
    RETURN QUERY SELECT p_order_id, false, 'invalid_state'::text;
    RETURN;
  END IF;

  IF v_verified_at IS NOT NULL THEN
    RETURN QUERY SELECT p_order_id, false, 'conflict'::text;
    RETURN;
  END IF;

  IF v_batch_id IS NOT NULL THEN
    PERFORM 1
      FROM public.batches b
     WHERE b.id = v_batch_id
       AND b.restaurant_id = p_restaurant_id
     FOR UPDATE;
  END IF;

  IF v_batch_id IS NOT NULL THEN
    SELECT *
      INTO v_norm
      FROM public.normalize_invalid_prepickup_batch_v2(
        p_restaurant_id, v_batch_id, p_solo_metrics, true
      );
    IF NOT COALESCE(v_norm.ok, false) THEN
      RETURN QUERY SELECT p_order_id, false, COALESCE(v_norm.reason, 'conflict'::text);
      RETURN;
    END IF;
    IF COALESCE(v_norm.normalized, false) THEN
      v_batch_id := NULL;
    END IF;
  END IF;

  IF v_rider_id IS NOT NULL THEN
    SELECT MIN(o.rider_started_at)
      INTO v_earliest_started_at
      FROM public.orders o
     WHERE v_batch_id IS NOT NULL
       AND o.restaurant_id = p_restaurant_id
       AND o.batch_id = v_batch_id
       AND o.id <> p_order_id
       AND o.rider_id = v_rider_id
       AND o.rider_started_at IS NOT NULL;
  END IF;

  UPDATE public.orders o
     SET order_status = 'out_for_delivery',
         pickup_otp_verified_at = db_now(),
         rider_started_at = CASE
           WHEN o.rider_id IS NOT NULL
             THEN COALESCE(LEAST(o.rider_started_at, v_earliest_started_at, db_now()), db_now())
           ELSE o.rider_started_at
         END,
         manual_dispatch = true,
         manual_dispatch_by = p_dispatched_by,
         manual_dispatch_note = 'Owner dispatch: visual pickup code confirmed'
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
     AND o.order_status = 'ready'
     AND o.pickup_otp_verified_at IS NULL;

  IF NOT FOUND THEN
    RETURN QUERY SELECT p_order_id, false, 'invalid_state'::text;
    RETURN;
  END IF;

  UPDATE public.order_pickup_codes c
     SET closed_at = db_now(),
         closed_reason = 'dispatched',
         closed_by = p_dispatched_by
   WHERE c.order_id = p_order_id
     AND c.closed_at IS NULL
     AND EXISTS (
       SELECT 1
         FROM public.orders own_o
        WHERE own_o.id = c.order_id
          AND own_o.restaurant_id = p_restaurant_id
     );

  RETURN QUERY SELECT p_order_id, true, 'dispatched'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.dispatch_order_pickup_v2(UUID, UUID, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_order_pickup_v2(UUID, UUID, TEXT, JSONB)
  TO service_role;

-- Legacy two-argument wrappers now delegate to the per-parcel v2 bodies.
CREATE OR REPLACE FUNCTION public.verify_order_pickup_code(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID
) RETURNS TABLE (order_id UUID, dispatched BOOLEAN, reason TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT * FROM public.verify_order_pickup_code_v2(p_restaurant_id, p_order_id, p_rider_id, NULL);
$$;

REVOKE ALL ON FUNCTION public.verify_order_pickup_code(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_order_pickup_code(UUID, UUID, UUID)
  TO service_role;

CREATE OR REPLACE FUNCTION public.dispatch_order_pickup(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_dispatched_by TEXT DEFAULT 'owner'
) RETURNS TABLE (order_id UUID, dispatched BOOLEAN, reason TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT * FROM public.dispatch_order_pickup_v2(p_restaurant_id, p_order_id, p_dispatched_by, NULL);
$$;

REVOKE ALL ON FUNCTION public.dispatch_order_pickup(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_order_pickup(UUID, UUID, TEXT)
  TO service_role;
