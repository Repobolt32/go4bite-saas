-- #203: batch-safe cancellation and solo survivor restoration.
--
-- Tenant-adapted saas port of the final upstream consolidated bodies
-- (20261228000004_batch_safe_cancellation.sql and
-- 20261228130000_survivor_metrics_hardening.sql) with p_restaurant_id as the
-- first parameter.
--
-- * Locks the target order and same-batch members in deterministic id order,
--   then the batch row (same lock order as acceptance/pickup verification).
-- * Idempotent no-op ('already_separated') when membership is already cleared.
-- * Refuses an active target (invalid_state) or missing order; never changes
--   the target's status, cancellation/refund fields, earnings, order_returns
--   row, or return OTP.
-- * Clears batch_id/batch_index for every member, applies precomputed solo
--   metrics to the single surviving active parcel only (excluding cancelled
--   and delivered members), and deletes the batch row after memberships clear
--   (FK RESTRICT).
-- * v2 hardening requires the expected survivor snapshot + tenant payout
--   settings snapshot under lock (stale_offer/invalid_payout/conflict),
--   applies complete metrics all-or-nothing, and refuses malformed batches
--   with more than two members.
-- * All order/batch reads, locks, updates and deletes are scoped to
--   p_restaurant_id.

CREATE OR REPLACE FUNCTION public.cancel_order_batch_cleanup(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_survivor_earning NUMERIC DEFAULT NULL,
  p_survivor_base_pay NUMERIC DEFAULT NULL,
  p_survivor_return_pay NUMERIC DEFAULT NULL,
  p_survivor_duration_seconds INTEGER DEFAULT NULL,
  p_survivor_eta_minutes INTEGER DEFAULT NULL
) RETURNS TABLE (
  ok BOOLEAN,
  reason TEXT,
  survivor_order_id UUID,
  batch_deleted BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_seed_batch_id UUID;
  v_batch_id UUID;
  v_status TEXT;
  v_survivor_id UUID;
  v_batch_existed BOOLEAN := false;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'cancel_order_batch_cleanup: p_restaurant_id is required';
  END IF;

  IF p_order_id IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_request'::text, NULL::UUID, false;
    RETURN;
  END IF;

  IF (p_survivor_earning IS NOT NULL AND (
        p_survivor_earning < 0
        OR p_survivor_earning = 'NaN'::numeric
        OR p_survivor_earning = 'Infinity'::numeric))
     OR (p_survivor_base_pay IS NOT NULL AND (
        p_survivor_base_pay < 0
        OR p_survivor_base_pay = 'NaN'::numeric
        OR p_survivor_base_pay = 'Infinity'::numeric))
     OR (p_survivor_return_pay IS NOT NULL AND (
        p_survivor_return_pay < 0
        OR p_survivor_return_pay = 'NaN'::numeric
        OR p_survivor_return_pay = 'Infinity'::numeric))
     OR (p_survivor_duration_seconds IS NOT NULL AND p_survivor_duration_seconds < 0)
     OR (p_survivor_eta_minutes IS NOT NULL AND p_survivor_eta_minutes < 0) THEN
    RETURN QUERY SELECT false, 'invalid_payout'::text, NULL::UUID, false;
    RETURN;
  END IF;

  -- Discover the batch (if any) before locking so all members are locked in
  -- deterministic id order (matches accept_second_order_batch and pickup RPCs).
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

  SELECT o.batch_id, o.order_status
    INTO v_batch_id, v_status
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text, NULL::UUID, false;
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

  IF v_batch_id IS NULL THEN
    RETURN QUERY SELECT true, 'already_separated'::text, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_status NOT IN ('cancelled', 'delivered') THEN
    RETURN QUERY SELECT false, 'invalid_state'::text, NULL::UUID, false;
    RETURN;
  END IF;

  -- Lock the batch row after orders (consistent lock order). Existing batch
  -- row is deleted after memberships are cleared (orders FK is RESTRICT).
  PERFORM 1
    FROM public.batches b
   WHERE b.id = v_batch_id
     AND b.restaurant_id = p_restaurant_id
   FOR UPDATE;
  v_batch_existed := FOUND;

  -- Only an active sibling is eligible for solo restoration. Cancelled and
  -- delivered members never have earnings rewritten by cleanup.
  SELECT o.id
    INTO v_survivor_id
    FROM public.orders o
   WHERE o.restaurant_id = p_restaurant_id
     AND o.batch_id = v_batch_id
     AND o.id <> p_order_id
     AND o.order_status NOT IN ('cancelled', 'delivered')
   ORDER BY o.id
   LIMIT 1;

  UPDATE public.orders o
     SET batch_id = NULL,
         batch_index = NULL
   WHERE o.restaurant_id = p_restaurant_id
     AND o.batch_id = v_batch_id;

  IF v_survivor_id IS NOT NULL THEN
    UPDATE public.orders o
       SET rider_earning = COALESCE(p_survivor_earning, o.rider_earning),
           rider_base_pay = COALESCE(p_survivor_base_pay, o.rider_base_pay),
           rider_return_pay = COALESCE(p_survivor_return_pay, o.rider_return_pay),
           duration_seconds = COALESCE(p_survivor_duration_seconds, o.duration_seconds),
           eta_minutes = COALESCE(p_survivor_eta_minutes, o.eta_minutes)
     WHERE o.id = v_survivor_id
       AND o.restaurant_id = p_restaurant_id
       AND o.order_status NOT IN ('cancelled', 'delivered');
  END IF;

  IF v_batch_existed THEN
    DELETE FROM public.batches b
     WHERE b.id = v_batch_id
       AND b.restaurant_id = p_restaurant_id;
  END IF;

  RETURN QUERY SELECT
    true,
    'separated'::text,
    v_survivor_id,
    v_batch_existed;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_order_batch_cleanup(
  UUID, UUID, NUMERIC, NUMERIC, NUMERIC, INTEGER, INTEGER
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_order_batch_cleanup(
  UUID, UUID, NUMERIC, NUMERIC, NUMERIC, INTEGER, INTEGER
) TO service_role;

CREATE OR REPLACE FUNCTION public.cancel_order_batch_cleanup_v2(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_survivor_earning NUMERIC DEFAULT NULL,
  p_survivor_base_pay NUMERIC DEFAULT NULL,
  p_survivor_return_pay NUMERIC DEFAULT NULL,
  p_survivor_duration_seconds INTEGER DEFAULT NULL,
  p_survivor_eta_minutes INTEGER DEFAULT NULL,
  p_expected_survivor_id UUID DEFAULT NULL,
  p_expected_survivor_status TEXT DEFAULT NULL,
  p_expected_survivor_distance_km NUMERIC DEFAULT NULL,
  p_expected_survivor_duration_seconds INTEGER DEFAULT NULL,
  p_expected_survivor_lat DOUBLE PRECISION DEFAULT NULL,
  p_expected_survivor_lng DOUBLE PRECISION DEFAULT NULL,
  p_expected_survivor_prep_deadline TIMESTAMPTZ DEFAULT NULL,
  p_expected_survivor_eta_minutes INTEGER DEFAULT NULL,
  p_expected_survivor_rider_earning NUMERIC DEFAULT NULL,
  p_expected_survivor_rider_base_pay NUMERIC DEFAULT NULL,
  p_expected_survivor_rider_return_pay NUMERIC DEFAULT NULL,
  p_expected_survivor_rider_peak_pay NUMERIC DEFAULT NULL,
  p_expected_base_rate_per_km INTEGER DEFAULT NULL,
  p_expected_return_pay_enabled BOOLEAN DEFAULT NULL,
  p_expected_return_pay_per_km INTEGER DEFAULT NULL,
  p_expected_peak_pay_enabled BOOLEAN DEFAULT NULL,
  p_expected_peak_pay_start TEXT DEFAULT NULL,
  p_expected_peak_pay_end TEXT DEFAULT NULL,
  p_expected_peak_pay_amount INTEGER DEFAULT NULL
) RETURNS TABLE (
  ok BOOLEAN,
  reason TEXT,
  survivor_order_id UUID,
  batch_deleted BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_seed_batch_id UUID;
  v_batch_id UUID;
  v_status TEXT;
  v_survivor_id UUID;
  v_survivor RECORD;
  v_member_count INTEGER := 0;
  v_batch_existed BOOLEAN := false;
  v_base_rate_per_km INTEGER;
  v_return_pay_enabled BOOLEAN;
  v_return_pay_per_km INTEGER;
  v_peak_pay_enabled BOOLEAN;
  v_peak_pay_start TEXT;
  v_peak_pay_end TEXT;
  v_peak_pay_amount INTEGER;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'cancel_order_batch_cleanup_v2: p_restaurant_id is required';
  END IF;

  IF p_order_id IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_request'::text, NULL::UUID, false;
    RETURN;
  END IF;

  IF (p_survivor_earning IS NOT NULL AND (
        p_survivor_earning < 0
        OR p_survivor_earning = 'NaN'::numeric
        OR p_survivor_earning = 'Infinity'::numeric))
     OR (p_survivor_base_pay IS NOT NULL AND (
        p_survivor_base_pay < 0
        OR p_survivor_base_pay = 'NaN'::numeric
        OR p_survivor_base_pay = 'Infinity'::numeric))
     OR (p_survivor_return_pay IS NOT NULL AND (
        p_survivor_return_pay < 0
        OR p_survivor_return_pay = 'NaN'::numeric
        OR p_survivor_return_pay = 'Infinity'::numeric))
     OR (p_survivor_duration_seconds IS NOT NULL AND p_survivor_duration_seconds < 0)
     OR (p_survivor_eta_minutes IS NOT NULL AND p_survivor_eta_minutes < 0) THEN
    RETURN QUERY SELECT false, 'invalid_payout'::text, NULL::UUID, false;
    RETURN;
  END IF;

  -- Discover the batch (if any) before locking so all members are locked in
  -- deterministic id order (matches accept_second_order_batch and pickup RPCs).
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

  SELECT o.batch_id, o.order_status
    INTO v_batch_id, v_status
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text, NULL::UUID, false;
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

  IF v_batch_id IS NULL THEN
    RETURN QUERY SELECT true, 'already_separated'::text, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_status NOT IN ('cancelled', 'delivered') THEN
    RETURN QUERY SELECT false, 'invalid_state'::text, NULL::UUID, false;
    RETURN;
  END IF;

  -- Lock the batch row after orders (consistent lock order). Existing batch
  -- row is deleted after memberships are cleared (orders FK is RESTRICT).
  PERFORM 1
    FROM public.batches b
   WHERE b.id = v_batch_id
     AND b.restaurant_id = p_restaurant_id
   FOR UPDATE;
  v_batch_existed := FOUND;

  SELECT COUNT(*)
    INTO v_member_count
    FROM public.orders o
   WHERE o.restaurant_id = p_restaurant_id
     AND o.batch_id = v_batch_id;

  IF v_member_count > 2 THEN
    RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, false;
    RETURN;
  END IF;

  -- Only an active sibling is eligible for solo restoration. Cancelled and
  -- delivered members never have earnings rewritten by cleanup.
  SELECT o.id
    INTO v_survivor_id
    FROM public.orders o
   WHERE o.restaurant_id = p_restaurant_id
     AND o.batch_id = v_batch_id
     AND o.id <> p_order_id
     AND o.order_status NOT IN ('cancelled', 'delivered')
   ORDER BY o.id
   LIMIT 1;

  IF v_survivor_id IS DISTINCT FROM p_expected_survivor_id THEN
    RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_survivor_id IS NULL THEN
    IF p_survivor_earning IS NOT NULL
       OR p_survivor_base_pay IS NOT NULL
       OR p_survivor_return_pay IS NOT NULL
       OR p_survivor_duration_seconds IS NOT NULL
       OR p_survivor_eta_minutes IS NOT NULL THEN
      RETURN QUERY SELECT false, 'invalid_payout'::text, NULL::UUID, false;
      RETURN;
    END IF;
  ELSE
    IF p_survivor_earning IS NULL
       OR p_survivor_base_pay IS NULL
       OR p_survivor_return_pay IS NULL
       OR p_survivor_duration_seconds IS NULL
       OR p_survivor_eta_minutes IS NULL THEN
      RETURN QUERY SELECT false, 'invalid_payout'::text, NULL::UUID, false;
      RETURN;
    END IF;

    SELECT o.order_status, o.distance_km, o.duration_seconds,
           o.lat, o.lng, o.prep_deadline, o.eta_minutes,
           o.rider_earning, o.rider_base_pay, o.rider_return_pay,
           o.rider_peak_pay
      INTO v_survivor
      FROM public.orders o
     WHERE o.id = v_survivor_id
       AND o.restaurant_id = p_restaurant_id;

    IF v_survivor.order_status IS DISTINCT FROM p_expected_survivor_status
       OR v_survivor.distance_km IS DISTINCT FROM p_expected_survivor_distance_km
       OR v_survivor.duration_seconds IS DISTINCT FROM p_expected_survivor_duration_seconds
       OR (v_survivor.lat IS NULL) IS DISTINCT FROM (p_expected_survivor_lat IS NULL)
       OR (v_survivor.lng IS NULL) IS DISTINCT FROM (p_expected_survivor_lng IS NULL)
       OR (v_survivor.lat IS NOT NULL AND abs(v_survivor.lat - p_expected_survivor_lat) > 1e-7)
       OR (v_survivor.lng IS NOT NULL AND abs(v_survivor.lng - p_expected_survivor_lng) > 1e-7)
       OR v_survivor.prep_deadline IS DISTINCT FROM p_expected_survivor_prep_deadline
       OR v_survivor.eta_minutes IS DISTINCT FROM p_expected_survivor_eta_minutes
       OR v_survivor.rider_earning IS DISTINCT FROM p_expected_survivor_rider_earning
       OR v_survivor.rider_base_pay IS DISTINCT FROM p_expected_survivor_rider_base_pay
       OR v_survivor.rider_return_pay IS DISTINCT FROM p_expected_survivor_rider_return_pay
       OR v_survivor.rider_peak_pay IS DISTINCT FROM p_expected_survivor_rider_peak_pay THEN
      RETURN QUERY SELECT false, 'stale_offer'::text, NULL::UUID, false;
      RETURN;
    END IF;

    -- Tenant payout settings snapshot under shared lock.
    v_base_rate_per_km := 12;
    v_return_pay_enabled := false;
    v_return_pay_per_km := 3;
    v_peak_pay_enabled := false;
    v_peak_pay_start := NULL;
    v_peak_pay_end := NULL;
    v_peak_pay_amount := 0;

    SELECT COALESCE(s.rider_base_rate_per_km, 12),
           COALESCE(s.return_pay_enabled, false),
           COALESCE(s.return_pay_per_km, 3),
           COALESCE(s.peak_pay_enabled, false),
           NULLIF(btrim(s.peak_pay_start), ''),
           NULLIF(btrim(s.peak_pay_end), ''),
           COALESCE(s.peak_pay_amount, 0)
      INTO v_base_rate_per_km, v_return_pay_enabled, v_return_pay_per_km,
           v_peak_pay_enabled, v_peak_pay_start, v_peak_pay_end, v_peak_pay_amount
      FROM public.restaurant_settings_v2 s
     WHERE s.restaurant_id = p_restaurant_id
     FOR SHARE;

    IF NOT FOUND THEN
      v_base_rate_per_km := 12;
      v_return_pay_enabled := false;
      v_return_pay_per_km := 3;
      v_peak_pay_enabled := false;
      v_peak_pay_start := NULL;
      v_peak_pay_end := NULL;
      v_peak_pay_amount := 0;
    END IF;

    IF p_expected_base_rate_per_km IS NULL
       OR p_expected_return_pay_enabled IS NULL
       OR p_expected_return_pay_per_km IS NULL
       OR p_expected_peak_pay_enabled IS NULL
       OR p_expected_peak_pay_amount IS NULL
       OR v_base_rate_per_km IS DISTINCT FROM p_expected_base_rate_per_km
       OR v_return_pay_enabled IS DISTINCT FROM p_expected_return_pay_enabled
       OR v_return_pay_per_km IS DISTINCT FROM p_expected_return_pay_per_km
       OR v_peak_pay_enabled IS DISTINCT FROM p_expected_peak_pay_enabled
       OR v_peak_pay_start IS DISTINCT FROM p_expected_peak_pay_start
       OR v_peak_pay_end IS DISTINCT FROM p_expected_peak_pay_end
       OR v_peak_pay_amount IS DISTINCT FROM p_expected_peak_pay_amount THEN
      RETURN QUERY SELECT false, 'stale_offer'::text, NULL::UUID, false;
      RETURN;
    END IF;
  END IF;

  UPDATE public.orders o
     SET batch_id = NULL,
         batch_index = NULL
   WHERE o.restaurant_id = p_restaurant_id
     AND o.batch_id = v_batch_id;

  IF v_survivor_id IS NOT NULL THEN
    UPDATE public.orders o
       SET rider_earning = p_survivor_earning,
           rider_base_pay = p_survivor_base_pay,
           rider_return_pay = p_survivor_return_pay,
           duration_seconds = p_survivor_duration_seconds,
           eta_minutes = p_survivor_eta_minutes
     WHERE o.id = v_survivor_id
       AND o.restaurant_id = p_restaurant_id
       AND o.order_status NOT IN ('cancelled', 'delivered');
  END IF;

  IF v_batch_existed THEN
    DELETE FROM public.batches b
     WHERE b.id = v_batch_id
       AND b.restaurant_id = p_restaurant_id;
  END IF;

  RETURN QUERY SELECT
    true,
    'separated'::text,
    v_survivor_id,
    v_batch_existed;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_order_batch_cleanup_v2(
  UUID, UUID, NUMERIC, NUMERIC, NUMERIC, INTEGER, INTEGER,
  UUID, TEXT, NUMERIC, INTEGER, DOUBLE PRECISION, DOUBLE PRECISION,
  TIMESTAMPTZ, INTEGER, NUMERIC, NUMERIC, NUMERIC, NUMERIC,
  INTEGER, BOOLEAN, INTEGER, BOOLEAN, TEXT, TEXT, INTEGER
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_order_batch_cleanup_v2(
  UUID, UUID, NUMERIC, NUMERIC, NUMERIC, INTEGER, INTEGER,
  UUID, TEXT, NUMERIC, INTEGER, DOUBLE PRECISION, DOUBLE PRECISION,
  TIMESTAMPTZ, INTEGER, NUMERIC, NUMERIC, NUMERIC, NUMERIC,
  INTEGER, BOOLEAN, INTEGER, BOOLEAN, TEXT, TEXT, INTEGER
) TO service_role;
