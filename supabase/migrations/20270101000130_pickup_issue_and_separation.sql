-- #203: pickup-issue recovery and post-pickup batch separation.
--
-- Tenant-adapted saas port of the final upstream consolidated bodies
-- (20261228000003_post_pickup_separation.sql and
-- 20261228130000_survivor_metrics_hardening.sql) with p_restaurant_id as the
-- first parameter.
--
-- * report_pickup_issue / report_pickup_issue_v2 revert a ready, uncollected
--   parcel (or the reported parcel of a pair) to preparing + owner-notified
--   (pickup_issue_at) and clear its rider assignment.
-- * Pre-pickup separation restores the surviving sibling's solo metrics.
-- * Post-pickup separation keeps the already-collected survivor's rider,
--   out_for_delivery status, pickup proof, timestamps, and delivery
--   obligation while clearing batch membership so the sequential-delivery
--   guard no longer blocks it.
-- * The v2 hardening body requires expected survivor snapshot + tenant payout
--   settings snapshots under lock (stale_offer/invalid_payout/conflict), applies
--   complete metrics all-or-nothing, refuses malformed >2 member batches, and
--   clears stale rider payout fields on the released parcel while preserving
--   frozen rider_peak_pay.
-- * All order/batch reads, locks, updates and deletes are scoped to
--   p_restaurant_id.

CREATE OR REPLACE FUNCTION public.report_pickup_issue(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_survivor_earning NUMERIC DEFAULT NULL,
  p_survivor_base_pay NUMERIC DEFAULT NULL,
  p_survivor_return_pay NUMERIC DEFAULT NULL,
  p_survivor_duration_seconds INTEGER DEFAULT NULL,
  p_survivor_eta_minutes INTEGER DEFAULT NULL
) RETURNS TABLE (
  ok BOOLEAN,
  reason TEXT,
  released_order_id UUID,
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
  v_rider_id UUID;
  v_status TEXT;
  v_pickup_verified_at TIMESTAMPTZ;
  v_rider_started_at TIMESTAMPTZ;
  v_pickup_issue_at TIMESTAMPTZ;
  v_survivor_id UUID;
  v_survivor_rider_id UUID;
  v_collected_count INTEGER := 0;
  v_active_sibling_count INTEGER := 0;
  v_batch_existed BOOLEAN := false;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'report_pickup_issue: p_restaurant_id is required';
  END IF;

  IF p_order_id IS NULL OR p_rider_id IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_request'::text, NULL::UUID, NULL::UUID, false;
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
    RETURN QUERY SELECT false, 'invalid_payout'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  -- Discover the batch (if any) before locking so all members are locked in
  -- deterministic id order (matches accept_second_order_batch).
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

  SELECT o.batch_id, o.rider_id, o.order_status, o.pickup_otp_verified_at,
         o.rider_started_at, o.pickup_issue_at
    INTO v_batch_id, v_rider_id, v_status, v_pickup_verified_at,
         v_rider_started_at, v_pickup_issue_at
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text, NULL::UUID, NULL::UUID, false;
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
    RETURN QUERY SELECT false, 'not_assigned'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  -- Only a held, ready, uncollected parcel with no pickup/verification
  -- progress may be reported. Closed pickup codes and rider_started_at mean
  -- dispatch/verification already touched the parcel (uncertain/in progress).
  IF v_status IN ('out_for_delivery', 'delivered') OR v_pickup_verified_at IS NOT NULL THEN
    RETURN QUERY SELECT false, 'already_collected'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_rider_started_at IS NOT NULL THEN
    RETURN QUERY SELECT false, 'pickup_started'::text, NULL::UUID, NULL::UUID, false;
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
    RETURN QUERY SELECT false, 'pickup_started'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_pickup_issue_at IS NOT NULL OR v_status <> 'ready' THEN
    RETURN QUERY SELECT false, 'invalid_state'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  -- Lock batch row after orders, then rider row + same per-rider advisory lock
  -- used by accept_second_order_batch (consistent lock ordering).
  IF v_batch_id IS NOT NULL THEN
    PERFORM 1
      FROM public.batches b
     WHERE b.id = v_batch_id
       AND b.restaurant_id = p_restaurant_id
     FOR UPDATE;
    v_batch_existed := FOUND;
  END IF;

  PERFORM 1 FROM public.riders r WHERE r.id = p_rider_id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtext(p_rider_id::text));

  -- Single-order parcel (or orphan/no batch membership): revert it in place.
  IF v_batch_id IS NULL THEN
    UPDATE public.orders o
       SET order_status = 'preparing',
           pickup_issue_at = db_now(),
           rider_id = NULL,
           rider_phone = NULL,
           rider_accepted_at = NULL,
           batch_id = NULL,
           batch_index = NULL
     WHERE o.id = p_order_id
       AND o.restaurant_id = p_restaurant_id
       AND o.rider_id = p_rider_id
       AND o.order_status = 'ready'
       AND o.pickup_otp_verified_at IS NULL;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'report_pickup_issue: concurrent change' USING ERRCODE = '40001';
    END IF;

    RETURN QUERY SELECT true, 'recovered'::text, p_order_id, NULL::UUID, false;
    RETURN;
  END IF;

  SELECT COUNT(*)
    INTO v_active_sibling_count
    FROM public.orders o
   WHERE o.restaurant_id = p_restaurant_id
     AND o.batch_id = v_batch_id
     AND o.id <> p_order_id
     AND o.order_status <> 'cancelled';

  SELECT COUNT(*)
    INTO v_collected_count
    FROM public.orders o
   WHERE o.restaurant_id = p_restaurant_id
     AND o.batch_id = v_batch_id
     AND o.id <> p_order_id
     AND o.order_status = 'out_for_delivery'
     AND o.pickup_otp_verified_at IS NOT NULL;

  -- Delivered siblings and out-for-delivery rows without pickup proof are
  -- terminal/invalid shapes: refuse rather than rewrite earnings or status.
  IF EXISTS (
    SELECT 1
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.batch_id = v_batch_id
       AND o.id <> p_order_id
       AND o.order_status <> 'cancelled'
       AND (
         o.order_status = 'delivered'
         OR (o.order_status = 'out_for_delivery' AND o.pickup_otp_verified_at IS NULL)
         OR o.order_status NOT IN ('preparing', 'ready', 'out_for_delivery')
       )
  ) THEN
    RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  -- Uncertain pickup progress on any non-collected sibling refuses recovery.
  -- A collected out-for-delivery sibling's verified timestamp, started marker
  -- and closed pickup code are expected and not treated as uncertain.
  IF EXISTS (
    SELECT 1
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.batch_id = v_batch_id
       AND o.id <> p_order_id
       AND o.order_status <> 'cancelled'
       AND NOT (o.order_status = 'out_for_delivery' AND o.pickup_otp_verified_at IS NOT NULL)
       AND (
         o.pickup_otp_verified_at IS NOT NULL
         OR o.rider_started_at IS NOT NULL
         OR EXISTS (
           SELECT 1
             FROM public.order_pickup_codes c
            WHERE c.order_id = o.id
              AND c.closed_at IS NOT NULL
              AND EXISTS (
                SELECT 1
                  FROM public.orders own_o
                 WHERE own_o.id = c.order_id
                   AND own_o.restaurant_id = p_restaurant_id
              )
         )
       )
  ) THEN
    RETURN QUERY SELECT false, 'pickup_started'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_collected_count > 1 THEN
    RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  -- Every active batch member must belong to the reporting rider.
  IF EXISTS (
    SELECT 1
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.batch_id = v_batch_id
       AND o.id <> p_order_id
       AND o.order_status <> 'cancelled'
       AND o.rider_id IS DISTINCT FROM p_rider_id
  ) THEN
    RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_collected_count = 1 THEN
    -- Post-pickup separation: the collected sibling must be the only
    -- surviving sibling; only the reported uncollected parcel is released.
    IF v_active_sibling_count <> 1 THEN
      RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, NULL::UUID, false;
      RETURN;
    END IF;

    SELECT o.id, o.rider_id
      INTO v_survivor_id, v_survivor_rider_id
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.batch_id = v_batch_id
       AND o.id <> p_order_id
       AND o.order_status = 'out_for_delivery'
       AND o.pickup_otp_verified_at IS NOT NULL
     ORDER BY o.id
     LIMIT 1;
  ELSE
    -- Pre-pickup separation: keep the available sibling with the rider.
    SELECT o.id, o.rider_id
      INTO v_survivor_id, v_survivor_rider_id
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.batch_id = v_batch_id
       AND o.id <> p_order_id
       AND o.order_status <> 'cancelled'
     ORDER BY o.id
     LIMIT 1;
  END IF;

  IF v_survivor_id IS NOT NULL AND v_survivor_rider_id IS DISTINCT FROM p_rider_id THEN
    RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  -- Membership first (FK is ON DELETE RESTRICT), then restore survivor and
  -- revert the reported parcel. Customer timestamps, prep_deadline,
  -- eta_minutes/duration_seconds on the reported parcel, original
  -- food_ready_at, and frozen rider_peak_pay on both are left untouched.
  -- The collected survivor keeps its rider assignment, out_for_delivery
  -- status, pickup proof, pickup-started timestamp, and delivery obligation.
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
       AND o.restaurant_id = p_restaurant_id;
  END IF;

  UPDATE public.orders o
     SET order_status = 'preparing',
         pickup_issue_at = db_now(),
         rider_id = NULL,
         rider_phone = NULL,
         rider_accepted_at = NULL,
         batch_id = NULL,
         batch_index = NULL
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
     AND o.rider_id = p_rider_id
     AND o.order_status = 'ready'
     AND o.pickup_otp_verified_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'report_pickup_issue: concurrent change' USING ERRCODE = '40001';
  END IF;

  IF v_batch_existed THEN
    DELETE FROM public.batches b
     WHERE b.id = v_batch_id
       AND b.restaurant_id = p_restaurant_id;
  END IF;

  RETURN QUERY SELECT
    true,
    'separated'::text,
    p_order_id,
    v_survivor_id,
    v_batch_existed;
END;
$$;

REVOKE ALL ON FUNCTION public.report_pickup_issue(
  UUID, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, INTEGER, INTEGER
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.report_pickup_issue(
  UUID, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, INTEGER, INTEGER
) TO service_role;

CREATE OR REPLACE FUNCTION public.report_pickup_issue_v2(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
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
  released_order_id UUID,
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
  v_rider_id UUID;
  v_status TEXT;
  v_pickup_verified_at TIMESTAMPTZ;
  v_rider_started_at TIMESTAMPTZ;
  v_pickup_issue_at TIMESTAMPTZ;
  v_survivor_id UUID;
  v_survivor_rider_id UUID;
  v_survivor RECORD;
  v_collected_count INTEGER := 0;
  v_active_sibling_count INTEGER := 0;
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
    RAISE EXCEPTION 'report_pickup_issue_v2: p_restaurant_id is required';
  END IF;

  IF p_order_id IS NULL OR p_rider_id IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_request'::text, NULL::UUID, NULL::UUID, false;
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
    RETURN QUERY SELECT false, 'invalid_payout'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  -- Discover the batch (if any) before locking so all members are locked in
  -- deterministic id order (matches accept_second_order_batch).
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

  SELECT o.batch_id, o.rider_id, o.order_status, o.pickup_otp_verified_at,
         o.rider_started_at, o.pickup_issue_at
    INTO v_batch_id, v_rider_id, v_status, v_pickup_verified_at,
         v_rider_started_at, v_pickup_issue_at
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text, NULL::UUID, NULL::UUID, false;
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
    RETURN QUERY SELECT false, 'not_assigned'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_status IN ('out_for_delivery', 'delivered') OR v_pickup_verified_at IS NOT NULL THEN
    RETURN QUERY SELECT false, 'already_collected'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_rider_started_at IS NOT NULL THEN
    RETURN QUERY SELECT false, 'pickup_started'::text, NULL::UUID, NULL::UUID, false;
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
    RETURN QUERY SELECT false, 'pickup_started'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_pickup_issue_at IS NOT NULL OR v_status <> 'ready' THEN
    RETURN QUERY SELECT false, 'invalid_state'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_batch_id IS NOT NULL THEN
    PERFORM 1
      FROM public.batches b
     WHERE b.id = v_batch_id
       AND b.restaurant_id = p_restaurant_id
     FOR UPDATE;
    v_batch_existed := FOUND;
  END IF;

  PERFORM 1 FROM public.riders r WHERE r.id = p_rider_id FOR UPDATE;
  PERFORM pg_advisory_xact_lock(hashtext(p_rider_id::text));

  -- Single-order parcel (or orphan/no batch membership): revert it in place.
  IF v_batch_id IS NULL THEN
    IF p_expected_survivor_id IS NOT NULL
       OR p_survivor_earning IS NOT NULL
       OR p_survivor_base_pay IS NOT NULL
       OR p_survivor_return_pay IS NOT NULL
       OR p_survivor_duration_seconds IS NOT NULL
       OR p_survivor_eta_minutes IS NOT NULL THEN
      RETURN QUERY SELECT false, 'invalid_payout'::text, NULL::UUID, NULL::UUID, false;
      RETURN;
    END IF;

    UPDATE public.orders o
       SET order_status = 'preparing',
           pickup_issue_at = db_now(),
           rider_id = NULL,
           rider_phone = NULL,
           rider_accepted_at = NULL,
           batch_id = NULL,
           batch_index = NULL,
           rider_earning = NULL,
           rider_base_pay = NULL,
           rider_return_pay = NULL,
           manual_dispatch = false,
           manual_dispatch_note = NULL
     WHERE o.id = p_order_id
       AND o.restaurant_id = p_restaurant_id
       AND o.rider_id = p_rider_id
       AND o.order_status = 'ready'
       AND o.pickup_otp_verified_at IS NULL;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'report_pickup_issue_v2: concurrent change' USING ERRCODE = '40001';
    END IF;

    RETURN QUERY SELECT true, 'recovered'::text, p_order_id, NULL::UUID, false;
    RETURN;
  END IF;

  SELECT COUNT(*)
    INTO v_member_count
    FROM public.orders o
   WHERE o.restaurant_id = p_restaurant_id
     AND o.batch_id = v_batch_id;

  IF v_member_count > 2 THEN
    RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  SELECT COUNT(*)
    INTO v_active_sibling_count
    FROM public.orders o
   WHERE o.restaurant_id = p_restaurant_id
     AND o.batch_id = v_batch_id
     AND o.id <> p_order_id
     AND o.order_status <> 'cancelled';

  SELECT COUNT(*)
    INTO v_collected_count
    FROM public.orders o
   WHERE o.restaurant_id = p_restaurant_id
     AND o.batch_id = v_batch_id
     AND o.id <> p_order_id
     AND o.order_status = 'out_for_delivery'
     AND o.pickup_otp_verified_at IS NOT NULL;

  IF EXISTS (
    SELECT 1
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.batch_id = v_batch_id
       AND o.id <> p_order_id
       AND o.order_status <> 'cancelled'
       AND (
         o.order_status = 'delivered'
         OR (o.order_status = 'out_for_delivery' AND o.pickup_otp_verified_at IS NULL)
         OR o.order_status NOT IN ('preparing', 'ready', 'out_for_delivery')
       )
  ) THEN
    RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.batch_id = v_batch_id
       AND o.id <> p_order_id
       AND o.order_status <> 'cancelled'
       AND NOT (o.order_status = 'out_for_delivery' AND o.pickup_otp_verified_at IS NOT NULL)
       AND (
         o.pickup_otp_verified_at IS NOT NULL
         OR o.rider_started_at IS NOT NULL
         OR EXISTS (
           SELECT 1
             FROM public.order_pickup_codes c
            WHERE c.order_id = o.id
              AND c.closed_at IS NOT NULL
              AND EXISTS (
                SELECT 1
                  FROM public.orders own_o
                 WHERE own_o.id = c.order_id
                   AND own_o.restaurant_id = p_restaurant_id
              )
         )
       )
  ) THEN
    RETURN QUERY SELECT false, 'pickup_started'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_collected_count > 1 THEN
    RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.batch_id = v_batch_id
       AND o.id <> p_order_id
       AND o.order_status <> 'cancelled'
       AND o.rider_id IS DISTINCT FROM p_rider_id
  ) THEN
    RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_collected_count = 1 THEN
    IF v_active_sibling_count <> 1 THEN
      RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, NULL::UUID, false;
      RETURN;
    END IF;

    SELECT o.id, o.rider_id
      INTO v_survivor_id, v_survivor_rider_id
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.batch_id = v_batch_id
       AND o.id <> p_order_id
       AND o.order_status = 'out_for_delivery'
       AND o.pickup_otp_verified_at IS NOT NULL
     ORDER BY o.id
     LIMIT 1;
  ELSE
    SELECT o.id, o.rider_id
      INTO v_survivor_id, v_survivor_rider_id
      FROM public.orders o
     WHERE o.restaurant_id = p_restaurant_id
       AND o.batch_id = v_batch_id
       AND o.id <> p_order_id
       AND o.order_status <> 'cancelled'
     ORDER BY o.id
     LIMIT 1;
  END IF;

  IF v_survivor_id IS DISTINCT FROM p_expected_survivor_id THEN
    RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_survivor_id IS NOT NULL AND v_survivor_rider_id IS DISTINCT FROM p_rider_id THEN
    RETURN QUERY SELECT false, 'conflict'::text, NULL::UUID, NULL::UUID, false;
    RETURN;
  END IF;

  IF v_survivor_id IS NULL THEN
    IF p_survivor_earning IS NOT NULL
       OR p_survivor_base_pay IS NOT NULL
       OR p_survivor_return_pay IS NOT NULL
       OR p_survivor_duration_seconds IS NOT NULL
       OR p_survivor_eta_minutes IS NOT NULL THEN
      RETURN QUERY SELECT false, 'invalid_payout'::text, NULL::UUID, NULL::UUID, false;
      RETURN;
    END IF;
  ELSE
    IF p_survivor_earning IS NULL
       OR p_survivor_base_pay IS NULL
       OR p_survivor_return_pay IS NULL
       OR p_survivor_duration_seconds IS NULL
       OR p_survivor_eta_minutes IS NULL THEN
      RETURN QUERY SELECT false, 'invalid_payout'::text, NULL::UUID, NULL::UUID, false;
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
      RETURN QUERY SELECT false, 'stale_offer'::text, NULL::UUID, NULL::UUID, false;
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
      RETURN QUERY SELECT false, 'stale_offer'::text, NULL::UUID, NULL::UUID, false;
      RETURN;
    END IF;
  END IF;

  -- Membership first (FK is ON DELETE RESTRICT), then restore survivor and
  -- revert the reported parcel. Customer timestamps, prep_deadline,
  -- eta_minutes/duration_seconds on the reported parcel, original
  -- food_ready_at, and frozen rider_peak_pay on both are left untouched.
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
       AND o.restaurant_id = p_restaurant_id;
  END IF;

  UPDATE public.orders o
     SET order_status = 'preparing',
         pickup_issue_at = db_now(),
         rider_id = NULL,
         rider_phone = NULL,
         rider_accepted_at = NULL,
         batch_id = NULL,
         batch_index = NULL,
         rider_earning = NULL,
         rider_base_pay = NULL,
         rider_return_pay = NULL,
         manual_dispatch = false,
         manual_dispatch_note = NULL
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
     AND o.rider_id = p_rider_id
     AND o.order_status = 'ready'
     AND o.pickup_otp_verified_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'report_pickup_issue_v2: concurrent change' USING ERRCODE = '40001';
  END IF;

  IF v_batch_existed THEN
    DELETE FROM public.batches b
     WHERE b.id = v_batch_id
       AND b.restaurant_id = p_restaurant_id;
  END IF;

  RETURN QUERY SELECT
    true,
    'separated'::text,
    p_order_id,
    v_survivor_id,
    v_batch_existed;
END;
$$;

REVOKE ALL ON FUNCTION public.report_pickup_issue_v2(
  UUID, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, INTEGER, INTEGER,
  UUID, TEXT, NUMERIC, INTEGER, DOUBLE PRECISION, DOUBLE PRECISION,
  TIMESTAMPTZ, INTEGER, NUMERIC, NUMERIC, NUMERIC, NUMERIC,
  INTEGER, BOOLEAN, INTEGER, BOOLEAN, TEXT, TEXT, INTEGER
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.report_pickup_issue_v2(
  UUID, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, INTEGER, INTEGER,
  UUID, TEXT, NUMERIC, INTEGER, DOUBLE PRECISION, DOUBLE PRECISION,
  TIMESTAMPTZ, INTEGER, NUMERIC, NUMERIC, NUMERIC, NUMERIC,
  INTEGER, BOOLEAN, INTEGER, BOOLEAN, TEXT, TEXT, INTEGER
) TO service_role;
