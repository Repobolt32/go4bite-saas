-- Ticket #202: ready-only automatic batching acceptance (saas).
--
-- Additive and restaurant-neutral. Creates the tenant-scoped, SECURITY DEFINER
-- acceptance RPC used by the rider second-order offer path. The manual owner
-- batching RPCs stay intact until the separate retirement ticket.
--
-- Tenant safety:
--   * p_restaurant_id is required and every order/batch/settings/rejection
--     lookup carries `restaurant_id = p_restaurant_id`.
--   * The rider must have an ACTIVE membership at p_restaurant_id.
--   * Capacity counts active orders per (restaurant_id, rider_id), so another
--     restaurant's orders never consume this tenant's cap or pair with it.
--   * Payout settings are read from this tenant's restaurant_settings_v2 row
--     under a shared row lock; a missing row uses the application defaults.
--
-- Atomicity:
--   * Locks the two order rows in id order, referenced batch rows, the rider
--     row, the tenant settings row (FOR SHARE), then the per-rider advisory
--     lock shared with enforce_rider_active_cap().
--   * Revalidates the quoted snapshot (route, deadlines, earnings, peak pay,
--     rider location, payout config) and structural eligibility under lock.
--   * Inserts the tenant-keyed batch row before updating orders (immediate FK
--     orders.batch_id -> batches.id), assigns the candidate, sets batch_index
--     and freezes rider_base_pay / rider_return_pay / rider_earning while
--     preserving each order's frozen rider_peak_pay.
--
-- Temporary saas deviations from upstream (recorded in ADR 0005):
--   * No global riders.outstanding_penalty_debt column; pending order_returns
--     at this tenant block acceptance instead (existing pending-return rule).
--     Tenant-keyed rider_debt_balances from #210 is not yet gated here.
--   * Per-tenant batching on/off switch lands in #205; this ticket always
--     enables ready-only automatic batching.
--   * orders.pickup_issue_at lands in #203; the pickup_issue predicate is omitted.

CREATE OR REPLACE FUNCTION public.accept_second_order_batch_v2(
  p_restaurant_id UUID,
  p_rider_id UUID,
  p_active_order_id UUID,
  p_candidate_order_id UUID,
  p_first_order_id UUID,
  p_second_order_id UUID,
  p_first_base_pay NUMERIC,
  p_first_return_pay NUMERIC,
  p_second_base_pay NUMERIC,
  p_second_return_pay NUMERIC,
  p_expected_active_status TEXT,
  p_expected_active_distance_km NUMERIC,
  p_expected_active_duration_seconds INTEGER,
  p_expected_active_lat DOUBLE PRECISION,
  p_expected_active_lng DOUBLE PRECISION,
  p_expected_active_prep_deadline TIMESTAMPTZ,
  p_expected_active_accepted_at TIMESTAMPTZ,
  p_expected_active_rider_accepted_at TIMESTAMPTZ,
  p_expected_active_created_at TIMESTAMPTZ,
  p_expected_active_eta_minutes INTEGER,
  p_expected_active_rider_earning NUMERIC,
  p_expected_active_rider_peak_pay NUMERIC,
  p_expected_candidate_status TEXT,
  p_expected_candidate_distance_km NUMERIC,
  p_expected_candidate_duration_seconds INTEGER,
  p_expected_candidate_lat DOUBLE PRECISION,
  p_expected_candidate_lng DOUBLE PRECISION,
  p_expected_candidate_prep_deadline TIMESTAMPTZ,
  p_expected_candidate_accepted_at TIMESTAMPTZ,
  p_expected_candidate_created_at TIMESTAMPTZ,
  p_expected_candidate_eta_minutes INTEGER,
  p_expected_candidate_rider_earning NUMERIC,
  p_expected_candidate_rider_peak_pay NUMERIC,
  p_expected_rider_location_lat DOUBLE PRECISION,
  p_expected_rider_location_lng DOUBLE PRECISION,
  p_expected_rider_location_updated_at TIMESTAMPTZ,
  p_expected_base_rate_per_km INTEGER,
  p_expected_return_pay_enabled BOOLEAN,
  p_expected_return_pay_per_km INTEGER,
  p_expected_peak_pay_enabled BOOLEAN,
  p_expected_peak_pay_start TEXT,
  p_expected_peak_pay_end TEXT,
  p_expected_peak_pay_amount INTEGER,
  p_trip_distance_km NUMERIC DEFAULT NULL
) RETURNS TABLE (
  accepted BOOLEAN,
  batch_id UUID,
  order_ids UUID[],
  stop_order JSONB,
  reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_batch_id UUID;
  v_rider RECORD;
  v_active RECORD;
  v_candidate RECORD;
  v_active_count INTEGER;
  v_conflict_batch_ids UUID[];
  v_trip_start TIMESTAMPTZ;
  v_base_rate_per_km INTEGER;
  v_return_pay_enabled BOOLEAN;
  v_return_pay_per_km INTEGER;
  v_peak_pay_enabled BOOLEAN;
  v_peak_pay_start TEXT;
  v_peak_pay_end TEXT;
  v_peak_pay_amount INTEGER;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'invalid_request'::text;
    RETURN;
  END IF;

  IF p_rider_id IS NULL
     OR p_active_order_id IS NULL
     OR p_candidate_order_id IS NULL
     OR p_first_order_id IS NULL
     OR p_second_order_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'invalid_request'::text;
    RETURN;
  END IF;

  IF p_active_order_id = p_candidate_order_id THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'invalid_request'::text;
    RETURN;
  END IF;

  IF p_first_order_id = p_second_order_id OR NOT (
    (p_first_order_id = p_active_order_id AND p_second_order_id = p_candidate_order_id)
    OR (p_first_order_id = p_candidate_order_id AND p_second_order_id = p_active_order_id)
  ) THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'invalid_stop_order'::text;
    RETURN;
  END IF;

  IF p_first_base_pay IS NULL
     OR p_first_return_pay IS NULL
     OR p_second_base_pay IS NULL
     OR p_second_return_pay IS NULL
     OR p_first_base_pay < 0
     OR p_first_return_pay < 0
     OR p_second_base_pay < 0
     OR p_second_return_pay < 0
     OR p_first_return_pay <> 0 THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'invalid_payout'::text;
    RETURN;
  END IF;

  -- Lock order: order rows in id order (tenant-scoped), then any sibling batch
  -- rows, then rider row, then settings row (shared), then per-rider advisory
  -- lock shared with the active-cap trigger.
  PERFORM 1
    FROM public.orders o
   WHERE o.id = ANY(ARRAY[p_active_order_id, p_candidate_order_id]::UUID[])
     AND o.restaurant_id = p_restaurant_id
   ORDER BY o.id
   FOR UPDATE;

  SELECT COALESCE(array_agg(b.id ORDER BY b.id), ARRAY[]::UUID[])
    INTO v_conflict_batch_ids
    FROM public.batches b
   WHERE b.restaurant_id = p_restaurant_id
     AND b.id IN (
       SELECT o.batch_id
         FROM public.orders o
        WHERE o.id = ANY(ARRAY[p_active_order_id, p_candidate_order_id]::UUID[])
          AND o.restaurant_id = p_restaurant_id
          AND o.batch_id IS NOT NULL
     );
  IF cardinality(v_conflict_batch_ids) > 0 THEN
    PERFORM 1
      FROM public.batches b
     WHERE b.id = ANY(v_conflict_batch_ids)
     ORDER BY b.id
     FOR UPDATE;
  END IF;

  SELECT r.id, r.phone, r.is_online, r.is_active,
         r.current_location, r.location_updated_at
    INTO v_rider
    FROM public.riders r
   WHERE r.id = p_rider_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'rider_not_found'::text;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(p_rider_id::text));

  IF v_rider.is_online IS DISTINCT FROM true
     OR v_rider.is_active IS DISTINCT FROM true THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'rider_ineligible'::text;
    RETURN;
  END IF;

  -- Active membership at the request tenant is mandatory.
  IF NOT EXISTS (
    SELECT 1
      FROM public.rider_memberships m
     WHERE m.rider_id = p_rider_id
       AND m.restaurant_id = p_restaurant_id
       AND m.status = 'active'
  ) THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'rider_ineligible'::text;
    RETURN;
  END IF;

  -- Temporary saas eligibility rule replacing upstream debt lock: a pending
  -- return handback at this tenant blocks second-order acceptance.
  IF EXISTS (
    SELECT 1
      FROM public.order_returns rr
     WHERE rr.rider_id = p_rider_id
       AND rr.restaurant_id = p_restaurant_id
       AND rr.status = 'pending'
  ) THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'rider_ineligible'::text;
    RETURN;
  END IF;

  -- DB-side location check: still the quoted snapshot, not in the future, and
  -- no older than 60 seconds on the database clock.
  IF v_rider.location_updated_at IS NULL
     OR p_expected_rider_location_updated_at IS NULL
     OR v_rider.location_updated_at IS DISTINCT FROM p_expected_rider_location_updated_at
     OR v_rider.location_updated_at > now()
     OR v_rider.location_updated_at < now() - interval '60 seconds'
     OR v_rider.current_location IS NULL
     OR jsonb_typeof(v_rider.current_location) IS DISTINCT FROM 'object'
     OR jsonb_typeof(v_rider.current_location -> 'lat') IS DISTINCT FROM 'number'
     OR jsonb_typeof(v_rider.current_location -> 'lng') IS DISTINCT FROM 'number'
     OR p_expected_rider_location_lat IS NULL
     OR p_expected_rider_location_lng IS NULL
     OR abs((v_rider.current_location ->> 'lat')::double precision
        - p_expected_rider_location_lat) > 1e-7
     OR abs((v_rider.current_location ->> 'lng')::double precision
        - p_expected_rider_location_lng) > 1e-7 THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'stale_location'::text;
    RETURN;
  END IF;

  SELECT o.id, o.rider_id, o.order_status, o.restaurant_id, o.batch_id,
         o.pickup_otp_verified_at, o.rider_started_at, o.rider_accepted_at, o.created_at,
         o.distance_km, o.duration_seconds, o.lat, o.lng, o.prep_deadline,
         o.accepted_at, o.eta_minutes, o.rider_earning, o.rider_peak_pay
    INTO v_active
    FROM public.orders o
   WHERE o.id = p_active_order_id
     AND o.restaurant_id = p_restaurant_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'active_not_found'::text;
    RETURN;
  END IF;

  SELECT o.id, o.rider_id, o.order_status, o.restaurant_id, o.batch_id,
         o.pickup_otp_verified_at, o.rider_started_at, o.rapido_booked_at, o.created_at,
         o.distance_km, o.duration_seconds, o.lat, o.lng, o.prep_deadline,
         o.accepted_at, o.eta_minutes, o.rider_earning, o.rider_peak_pay
    INTO v_candidate
    FROM public.orders o
   WHERE o.id = p_candidate_order_id
     AND o.restaurant_id = p_restaurant_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'candidate_not_found'::text;
    RETURN;
  END IF;

  -- Snapshot validation under lock: any route/deadline/peak/timestamp/status
  -- change since the quote or pre-RPC recompute refuses the stale offer.
  IF v_active.order_status IS DISTINCT FROM p_expected_active_status
     OR v_candidate.order_status IS DISTINCT FROM p_expected_candidate_status
     OR v_active.distance_km IS DISTINCT FROM p_expected_active_distance_km
     OR v_candidate.distance_km IS DISTINCT FROM p_expected_candidate_distance_km
     OR v_active.duration_seconds IS DISTINCT FROM p_expected_active_duration_seconds
     OR v_candidate.duration_seconds IS DISTINCT FROM p_expected_candidate_duration_seconds
     OR (v_active.lat IS NULL) IS DISTINCT FROM (p_expected_active_lat IS NULL)
     OR (v_candidate.lat IS NULL) IS DISTINCT FROM (p_expected_candidate_lat IS NULL)
     OR (v_active.lng IS NULL) IS DISTINCT FROM (p_expected_active_lng IS NULL)
     OR (v_candidate.lng IS NULL) IS DISTINCT FROM (p_expected_candidate_lng IS NULL)
     OR (v_active.lat IS NOT NULL AND abs(v_active.lat - p_expected_active_lat) > 1e-7)
     OR (v_candidate.lat IS NOT NULL AND abs(v_candidate.lat - p_expected_candidate_lat) > 1e-7)
     OR (v_active.lng IS NOT NULL AND abs(v_active.lng - p_expected_active_lng) > 1e-7)
     OR (v_candidate.lng IS NOT NULL AND abs(v_candidate.lng - p_expected_candidate_lng) > 1e-7)
     OR v_active.prep_deadline IS DISTINCT FROM p_expected_active_prep_deadline
     OR v_candidate.prep_deadline IS DISTINCT FROM p_expected_candidate_prep_deadline
     OR v_active.accepted_at IS DISTINCT FROM p_expected_active_accepted_at
     OR v_candidate.accepted_at IS DISTINCT FROM p_expected_candidate_accepted_at
     OR v_active.rider_accepted_at IS DISTINCT FROM p_expected_active_rider_accepted_at
     OR v_active.created_at IS DISTINCT FROM p_expected_active_created_at
     OR v_candidate.created_at IS DISTINCT FROM p_expected_candidate_created_at
     OR v_active.eta_minutes IS DISTINCT FROM p_expected_active_eta_minutes
     OR v_candidate.eta_minutes IS DISTINCT FROM p_expected_candidate_eta_minutes
     OR v_active.rider_earning IS DISTINCT FROM p_expected_active_rider_earning
     OR v_candidate.rider_earning IS DISTINCT FROM p_expected_candidate_rider_earning
     OR v_active.rider_peak_pay IS DISTINCT FROM p_expected_active_rider_peak_pay
     OR v_candidate.rider_peak_pay IS DISTINCT FROM p_expected_candidate_rider_peak_pay THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'stale_offer'::text;
    RETURN;
  END IF;

  -- Tenant payout settings snapshot under shared lock (defaults match saas
  -- DEFAULT_RIDER_PAYOUT when the tenant has no settings row yet).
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
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'stale_offer'::text;
    RETURN;
  END IF;

  IF v_active.rider_id IS DISTINCT FROM p_rider_id THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'active_unavailable'::text;
    RETURN;
  END IF;
  IF v_active.batch_id IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'already_batched'::text;
    RETURN;
  END IF;
  IF v_active.pickup_otp_verified_at IS NOT NULL
     OR v_active.rider_started_at IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM public.order_pickup_codes c
        WHERE c.order_id = p_active_order_id
          AND c.restaurant_id = p_restaurant_id
          AND c.closed_at IS NOT NULL
     ) THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'pickup_started'::text;
    RETURN;
  END IF;
  IF v_active.order_status <> 'ready' THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'invalid_state'::text;
    RETURN;
  END IF;

  IF v_candidate.rider_id IS NOT NULL OR v_candidate.rapido_booked_at IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'candidate_unavailable'::text;
    RETURN;
  END IF;
  IF v_candidate.batch_id IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'already_batched'::text;
    RETURN;
  END IF;
  IF v_candidate.pickup_otp_verified_at IS NOT NULL
     OR v_candidate.rider_started_at IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM public.order_pickup_codes c
        WHERE c.order_id = p_candidate_order_id
          AND c.restaurant_id = p_restaurant_id
          AND c.closed_at IS NOT NULL
     ) THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'pickup_started'::text;
    RETURN;
  END IF;
  IF v_candidate.order_status <> 'ready' THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'invalid_state'::text;
    RETURN;
  END IF;

  -- Capacity is per (restaurant_id, rider_id): orders in another tenant never
  -- count toward this tenant's two-order cap.
  SELECT COUNT(*)
    INTO v_active_count
    FROM public.orders o
   WHERE o.rider_id = p_rider_id
     AND o.restaurant_id = p_restaurant_id
     AND o.order_status NOT IN ('delivered', 'cancelled')
     AND o.id <> p_candidate_order_id;
  IF v_active_count >= 2 THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'capacity'::text;
    RETURN;
  END IF;

  -- A candidate declined during this active-order trip is suppressed; a
  -- rejection recorded for another tenant never suppresses this tenant.
  v_trip_start := COALESCE(v_active.rider_accepted_at, v_active.created_at);
  IF v_trip_start IS NOT NULL AND EXISTS (
    SELECT 1
      FROM public.rider_offer_rejections rr
     WHERE rr.rider_id = p_rider_id
       AND rr.restaurant_id = p_restaurant_id
       AND rr.order_id = p_candidate_order_id
       AND rr.rejected_at >= v_trip_start
  ) THEN
    RETURN QUERY SELECT false, NULL::UUID, NULL::UUID[], '[]'::jsonb, 'suppressed'::text;
    RETURN;
  END IF;

  v_batch_id := gen_random_uuid();
  INSERT INTO public.batches
    (id, rider_id, order_ids, stop_order, trip_distance_km, trip_dead_miles, created_by, restaurant_id)
  VALUES
    (v_batch_id, p_rider_id,
     ARRAY[p_first_order_id, p_second_order_id],
     to_jsonb(ARRAY[p_first_order_id, p_second_order_id]),
     p_trip_distance_km, 0, 'automatic_batch', p_restaurant_id);

  IF p_first_order_id = p_candidate_order_id THEN
    UPDATE public.orders o
       SET rider_id = p_rider_id,
           rider_phone = v_rider.phone,
           rider_accepted_at = now(),
           batch_id = v_batch_id,
           batch_index = 1,
           rider_base_pay = p_first_base_pay,
           rider_return_pay = p_first_return_pay,
           rider_earning = p_first_base_pay + p_first_return_pay + COALESCE(o.rider_peak_pay, 0)
     WHERE o.id = p_candidate_order_id
       AND o.restaurant_id = p_restaurant_id
       AND o.rider_id IS NULL
       AND o.order_status = 'ready'
       AND o.batch_id IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'accept_second_order_batch_v2: concurrent candidate change' USING ERRCODE = '40001';
    END IF;

    UPDATE public.orders o
       SET batch_id = v_batch_id,
           batch_index = 2,
           rider_phone = v_rider.phone,
           rider_base_pay = p_second_base_pay,
           rider_return_pay = p_second_return_pay,
           rider_earning = p_second_base_pay + p_second_return_pay + COALESCE(o.rider_peak_pay, 0)
     WHERE o.id = p_active_order_id
       AND o.restaurant_id = p_restaurant_id
       AND o.rider_id = p_rider_id
       AND o.order_status = 'ready'
       AND o.batch_id IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'accept_second_order_batch_v2: concurrent active change' USING ERRCODE = '40001';
    END IF;
  ELSE
    UPDATE public.orders o
       SET rider_id = p_rider_id,
           rider_phone = v_rider.phone,
           rider_accepted_at = now(),
           batch_id = v_batch_id,
           batch_index = 2,
           rider_base_pay = p_second_base_pay,
           rider_return_pay = p_second_return_pay,
           rider_earning = p_second_base_pay + p_second_return_pay + COALESCE(o.rider_peak_pay, 0)
     WHERE o.id = p_candidate_order_id
       AND o.restaurant_id = p_restaurant_id
       AND o.rider_id IS NULL
       AND o.order_status = 'ready'
       AND o.batch_id IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'accept_second_order_batch_v2: concurrent candidate change' USING ERRCODE = '40001';
    END IF;

    UPDATE public.orders o
       SET batch_id = v_batch_id,
           batch_index = 1,
           rider_phone = v_rider.phone,
           rider_base_pay = p_first_base_pay,
           rider_return_pay = p_first_return_pay,
           rider_earning = p_first_base_pay + p_first_return_pay + COALESCE(o.rider_peak_pay, 0)
     WHERE o.id = p_active_order_id
       AND o.restaurant_id = p_restaurant_id
       AND o.rider_id = p_rider_id
       AND o.order_status = 'ready'
       AND o.batch_id IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'accept_second_order_batch_v2: concurrent active change' USING ERRCODE = '40001';
    END IF;
  END IF;

  RETURN QUERY SELECT
    true,
    v_batch_id,
    ARRAY[p_first_order_id, p_second_order_id],
    to_jsonb(ARRAY[p_first_order_id, p_second_order_id]),
    'accepted'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.accept_second_order_batch_v2(
  UUID, UUID, UUID, UUID, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, NUMERIC,
  TEXT, NUMERIC, INTEGER, DOUBLE PRECISION, DOUBLE PRECISION,
  TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, NUMERIC, NUMERIC,
  TEXT, NUMERIC, INTEGER, DOUBLE PRECISION, DOUBLE PRECISION,
  TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, NUMERIC, NUMERIC,
  DOUBLE PRECISION, DOUBLE PRECISION, TIMESTAMPTZ,
  INTEGER, BOOLEAN, INTEGER, BOOLEAN, TEXT, TEXT, INTEGER,
  NUMERIC
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accept_second_order_batch_v2(
  UUID, UUID, UUID, UUID, UUID, UUID, NUMERIC, NUMERIC, NUMERIC, NUMERIC,
  TEXT, NUMERIC, INTEGER, DOUBLE PRECISION, DOUBLE PRECISION,
  TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, NUMERIC, NUMERIC,
  TEXT, NUMERIC, INTEGER, DOUBLE PRECISION, DOUBLE PRECISION,
  TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, INTEGER, NUMERIC, NUMERIC,
  DOUBLE PRECISION, DOUBLE PRECISION, TIMESTAMPTZ,
  INTEGER, BOOLEAN, INTEGER, BOOLEAN, TEXT, TEXT, INTEGER,
  NUMERIC
) TO service_role;
