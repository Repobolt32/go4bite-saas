-- #203: legacy invalid pre-pickup batch normalization.
--
-- Tenant-adapted saas port of the final upstream hardening body
-- (20261229000000_review_214_215_hardening.sql). Additive; legacy batch RPCs
-- stay intact until the retirement ticket.
--
-- Payout expectations use this tenant's restaurant_settings_v2 fields
-- (rider_base_rate_per_km, return_pay_enabled, return_pay_per_km,
-- peak_pay_enabled, peak_pay_start, peak_pay_end, peak_pay_amount) under a
-- shared row lock; a missing row uses the application defaults. Every order
-- and batch lookup/update carries restaurant_id = p_restaurant_id.
--
-- Behavior:
--   * validates survivor metrics under lock against an expected survivor
--     snapshot + payout-config snapshot (stale_offer/invalid_payout/conflict
--     refused with no writes)
--   * requires complete all-or-nothing metrics (earning, base_pay, return_pay,
--     duration_seconds, eta_minutes) and applies them directly
--   * clears memberships and deletes the batch row only after all validation
--     succeeds

CREATE OR REPLACE FUNCTION public.normalize_invalid_prepickup_batch_v2(
  p_restaurant_id UUID,
  p_batch_id UUID,
  p_metrics JSONB DEFAULT NULL,
  p_apply BOOLEAN DEFAULT true
) RETURNS TABLE (ok BOOLEAN, normalized BOOLEAN, reason TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_batch_exists BOOLEAN := false;
  v_batch_rider_id UUID;
  v_member_count INTEGER := 0;
  v_valid_ready_count INTEGER := 0;
  v_valid_index_count INTEGER := 0;
  v_survivor_count INTEGER := 0;
  v_seen_count INTEGER := 0;
  v_payout JSONB;
  v_metric JSONB;
  v_expected JSONB;
  v_metric_order_id UUID;
  v_survivor RECORD;
  v_i INTEGER;
  v_earning NUMERIC;
  v_base_pay NUMERIC;
  v_return_pay NUMERIC;
  v_duration_num NUMERIC;
  v_eta_num NUMERIC;
  v_duration_seconds INTEGER;
  v_eta_minutes INTEGER;
  v_exp_status TEXT;
  v_exp_distance NUMERIC;
  v_exp_duration INTEGER;
  v_exp_lat DOUBLE PRECISION;
  v_exp_lng DOUBLE PRECISION;
  v_exp_prep TIMESTAMPTZ;
  v_exp_eta INTEGER;
  v_exp_earning NUMERIC;
  v_exp_base NUMERIC;
  v_exp_return NUMERIC;
  v_exp_peak NUMERIC;
  v_exp_base_rate INTEGER;
  v_exp_return_enabled BOOLEAN;
  v_exp_return_per_km INTEGER;
  v_exp_peak_enabled BOOLEAN;
  v_exp_peak_start TEXT;
  v_exp_peak_end TEXT;
  v_exp_peak_amount INTEGER;
  v_num NUMERIC;
  v_int_num NUMERIC;
  v_base_rate INTEGER;
  v_return_enabled BOOLEAN;
  v_return_per_km INTEGER;
  v_peak_enabled BOOLEAN;
  v_peak_start TEXT;
  v_peak_end TEXT;
  v_peak_amount INTEGER;
  v_survivor_ids UUID[] := ARRAY[]::UUID[];
  v_earnings NUMERIC[] := ARRAY[]::NUMERIC[];
  v_base_pays NUMERIC[] := ARRAY[]::NUMERIC[];
  v_return_pays NUMERIC[] := ARRAY[]::NUMERIC[];
  v_durations INTEGER[] := ARRAY[]::INTEGER[];
  v_etas INTEGER[] := ARRAY[]::INTEGER[];
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'normalize_invalid_prepickup_batch_v2: p_restaurant_id is required';
  END IF;

  IF p_batch_id IS NULL THEN
    RETURN QUERY SELECT true, false, 'missing'::text;
    RETURN;
  END IF;

  -- Lock all current batch members in deterministic id order, then the batch
  -- row, matching verify/dispatch/accept lock ordering. Cross-tenant rows are
  -- never locked or read.
  PERFORM 1
    FROM public.orders o
   WHERE o.batch_id = p_batch_id
     AND o.restaurant_id = p_restaurant_id
   ORDER BY o.id
   FOR UPDATE;

  SELECT true, b.rider_id
    INTO v_batch_exists, v_batch_rider_id
    FROM public.batches b
   WHERE b.id = p_batch_id
     AND b.restaurant_id = p_restaurant_id
   FOR UPDATE;
  IF NOT FOUND THEN
    v_batch_exists := false;
    v_batch_rider_id := NULL;
  END IF;

  -- Any collected/OFD/delivered/uncertain parcel protects the whole batch
  -- from legacy normalization. A cancelled member's cancelled pickup code is
  -- not progress; any other closed code (including a dispatched code on a
  -- cancelled row) is uncertain.
  IF EXISTS (
    SELECT 1
      FROM public.orders o
     WHERE o.batch_id = p_batch_id
       AND o.restaurant_id = p_restaurant_id
       AND (
         o.order_status IN ('out_for_delivery', 'delivered')
         OR o.pickup_otp_verified_at IS NOT NULL
         OR o.rider_started_at IS NOT NULL
         OR EXISTS (
           SELECT 1
             FROM public.order_pickup_codes c
            WHERE c.order_id = o.id
              AND c.closed_at IS NOT NULL
              AND (o.order_status <> 'cancelled' OR c.closed_reason IS DISTINCT FROM 'cancelled')
              AND EXISTS (
                SELECT 1
                  FROM public.orders own_o
                 WHERE own_o.id = c.order_id
                   AND own_o.restaurant_id = p_restaurant_id
              )
         )
       )
  ) THEN
    RETURN QUERY SELECT true, false, 'protected'::text;
    RETURN;
  END IF;

  SELECT COUNT(*)
    INTO v_member_count
    FROM public.orders o
   WHERE o.batch_id = p_batch_id
     AND o.restaurant_id = p_restaurant_id;
  IF v_member_count = 0 THEN
    RETURN QUERY SELECT true, false, 'empty'::text;
    RETURN;
  END IF;

  -- A valid pre-pickup automatic batch: existing matching batch row, exactly
  -- two ready uncollected assigned members with distinct indices 1 and 2.
  IF v_batch_exists AND v_batch_rider_id IS NOT NULL AND v_member_count = 2 THEN
    SELECT COUNT(*)
      INTO v_valid_ready_count
      FROM public.orders o
     WHERE o.batch_id = p_batch_id
       AND o.restaurant_id = p_restaurant_id
       AND o.order_status = 'ready'
       AND o.pickup_otp_verified_at IS NULL
       AND o.rider_started_at IS NULL
       AND o.pickup_issue_at IS NULL
       AND o.rider_id = v_batch_rider_id
       AND o.batch_index IN (1, 2);
    SELECT COUNT(DISTINCT o.batch_index)
      INTO v_valid_index_count
      FROM public.orders o
     WHERE o.batch_id = p_batch_id
       AND o.restaurant_id = p_restaurant_id
       AND o.batch_index IN (1, 2);
    IF v_valid_ready_count = 2 AND v_valid_index_count = 2 THEN
      RETURN QUERY SELECT true, false, 'valid'::text;
      RETURN;
    END IF;
  END IF;

  IF p_apply IS NOT TRUE THEN
    RETURN QUERY SELECT true, false, 'invalid'::text;
    RETURN;
  END IF;

  SELECT COUNT(*)
    INTO v_survivor_count
    FROM public.orders o
   WHERE o.batch_id = p_batch_id
     AND o.restaurant_id = p_restaurant_id
     AND o.rider_id IS NOT NULL
     AND o.order_status NOT IN ('cancelled', 'delivered', 'out_for_delivery');

  IF v_survivor_count = 0 THEN
    IF p_metrics IS NOT NULL THEN
      IF jsonb_typeof(p_metrics) = 'array' THEN
        IF jsonb_array_length(p_metrics) > 0 THEN
          RETURN QUERY SELECT false, false, 'invalid_payout'::text;
          RETURN;
        END IF;
      ELSIF jsonb_typeof(p_metrics) = 'object'
        AND p_metrics ? 'survivors'
        AND jsonb_typeof(p_metrics -> 'survivors') = 'array'
        AND jsonb_array_length(p_metrics -> 'survivors') = 0 THEN
        NULL;
      ELSE
        RETURN QUERY SELECT false, false, 'invalid_payout'::text;
        RETURN;
      END IF;
    END IF;
  ELSE
    IF p_metrics IS NULL
       OR jsonb_typeof(p_metrics) IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_metrics -> 'payout') IS DISTINCT FROM 'object'
       OR jsonb_typeof(p_metrics -> 'survivors') IS DISTINCT FROM 'array' THEN
      RETURN QUERY SELECT false, false, 'invalid_payout'::text;
      RETURN;
    END IF;

    IF jsonb_array_length(p_metrics -> 'survivors') <> v_survivor_count THEN
      RETURN QUERY SELECT false, false, 'conflict'::text;
      RETURN;
    END IF;

    v_payout := p_metrics -> 'payout';
    IF NOT (
      v_payout ? 'rider_base_rate_per_km'
      AND v_payout ? 'return_pay_enabled'
      AND v_payout ? 'return_pay_per_km'
      AND v_payout ? 'peak_pay_enabled'
      AND v_payout ? 'peak_pay_start'
      AND v_payout ? 'peak_pay_end'
      AND v_payout ? 'peak_pay_amount'
    ) THEN
      RETURN QUERY SELECT false, false, 'invalid_payout'::text;
      RETURN;
    END IF;

    IF jsonb_typeof(v_payout -> 'rider_base_rate_per_km') IS DISTINCT FROM 'number'
       OR jsonb_typeof(v_payout -> 'return_pay_enabled') IS DISTINCT FROM 'boolean'
       OR jsonb_typeof(v_payout -> 'return_pay_per_km') IS DISTINCT FROM 'number'
       OR jsonb_typeof(v_payout -> 'peak_pay_enabled') IS DISTINCT FROM 'boolean'
       OR COALESCE(jsonb_typeof(v_payout -> 'peak_pay_start'), '') NOT IN ('string', 'null')
       OR COALESCE(jsonb_typeof(v_payout -> 'peak_pay_end'), '') NOT IN ('string', 'null')
       OR jsonb_typeof(v_payout -> 'peak_pay_amount') IS DISTINCT FROM 'number' THEN
      RETURN QUERY SELECT false, false, 'invalid_payout'::text;
      RETURN;
    END IF;

    v_num := (v_payout ->> 'rider_base_rate_per_km')::numeric;
    IF v_num < 0 OR v_num > 2147483647 OR v_num <> trunc(v_num) THEN
      RETURN QUERY SELECT false, false, 'invalid_payout'::text;
      RETURN;
    END IF;
    v_exp_base_rate := v_num::integer;
    v_exp_return_enabled := (v_payout ->> 'return_pay_enabled')::boolean;
    v_int_num := (v_payout ->> 'return_pay_per_km')::numeric;
    v_num := (v_payout ->> 'peak_pay_amount')::numeric;
    IF v_int_num < 0 OR v_int_num > 2147483647 OR v_int_num <> trunc(v_int_num)
       OR v_num < 0 OR v_num > 2147483647 OR v_num <> trunc(v_num) THEN
      RETURN QUERY SELECT false, false, 'invalid_payout'::text;
      RETURN;
    END IF;
    v_exp_return_per_km := v_int_num::integer;
    v_exp_peak_enabled := (v_payout ->> 'peak_pay_enabled')::boolean;
    v_exp_peak_start := CASE WHEN jsonb_typeof(v_payout -> 'peak_pay_start') = 'string'
      THEN v_payout ->> 'peak_pay_start' ELSE NULL END;
    v_exp_peak_end := CASE WHEN jsonb_typeof(v_payout -> 'peak_pay_end') = 'string'
      THEN v_payout ->> 'peak_pay_end' ELSE NULL END;
    v_exp_peak_amount := v_num::integer;

    -- Tenant payout settings snapshot under shared lock (saas defaults).
    v_base_rate := 12;
    v_return_enabled := false;
    v_return_per_km := 3;
    v_peak_enabled := false;
    v_peak_start := NULL;
    v_peak_end := NULL;
    v_peak_amount := 0;

    SELECT COALESCE(s.rider_base_rate_per_km, 12),
           COALESCE(s.return_pay_enabled, false),
           COALESCE(s.return_pay_per_km, 3),
           COALESCE(s.peak_pay_enabled, false),
           NULLIF(btrim(s.peak_pay_start), ''),
           NULLIF(btrim(s.peak_pay_end), ''),
           COALESCE(s.peak_pay_amount, 0)
      INTO v_base_rate, v_return_enabled, v_return_per_km,
           v_peak_enabled, v_peak_start, v_peak_end, v_peak_amount
      FROM public.restaurant_settings_v2 s
     WHERE s.restaurant_id = p_restaurant_id
     FOR SHARE;
    IF NOT FOUND THEN
      v_base_rate := 12;
      v_return_enabled := false;
      v_return_per_km := 3;
      v_peak_enabled := false;
      v_peak_start := NULL;
      v_peak_end := NULL;
      v_peak_amount := 0;
    END IF;

    IF v_base_rate IS DISTINCT FROM v_exp_base_rate
       OR v_return_enabled IS DISTINCT FROM v_exp_return_enabled
       OR v_return_per_km IS DISTINCT FROM v_exp_return_per_km
       OR v_peak_enabled IS DISTINCT FROM v_exp_peak_enabled
       OR v_peak_start IS DISTINCT FROM v_exp_peak_start
       OR v_peak_end IS DISTINCT FROM v_exp_peak_end
       OR v_peak_amount IS DISTINCT FROM v_exp_peak_amount THEN
      RETURN QUERY SELECT false, false, 'stale_offer'::text;
      RETURN;
    END IF;

    FOR v_metric IN SELECT value FROM jsonb_array_elements(p_metrics -> 'survivors')
    LOOP
      IF jsonb_typeof(v_metric) IS DISTINCT FROM 'object'
         OR jsonb_typeof(v_metric -> 'order_id') IS DISTINCT FROM 'string'
         OR (v_metric ->> 'order_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        RETURN QUERY SELECT false, false, 'invalid_payout'::text;
        RETURN;
      END IF;
      v_metric_order_id := (v_metric ->> 'order_id')::uuid;
      IF v_metric_order_id = ANY(v_survivor_ids) THEN
        RETURN QUERY SELECT false, false, 'conflict'::text;
        RETURN;
      END IF;

      SELECT o.id, o.order_status, o.distance_km, o.duration_seconds,
             o.lat, o.lng, o.prep_deadline, o.eta_minutes,
             o.rider_earning, o.rider_base_pay, o.rider_return_pay, o.rider_peak_pay
        INTO v_survivor
        FROM public.orders o
       WHERE o.id = v_metric_order_id
         AND o.batch_id = p_batch_id
         AND o.restaurant_id = p_restaurant_id
         AND o.rider_id IS NOT NULL
         AND o.order_status NOT IN ('cancelled', 'delivered', 'out_for_delivery');
      IF NOT FOUND THEN
        RETURN QUERY SELECT false, false, 'conflict'::text;
        RETURN;
      END IF;

      IF NOT (
        v_metric ? 'earning'
        AND v_metric ? 'base_pay'
        AND v_metric ? 'return_pay'
        AND v_metric ? 'duration_seconds'
        AND v_metric ? 'eta_minutes'
      )
         OR jsonb_typeof(v_metric -> 'earning') IS DISTINCT FROM 'number'
         OR jsonb_typeof(v_metric -> 'base_pay') IS DISTINCT FROM 'number'
         OR jsonb_typeof(v_metric -> 'return_pay') IS DISTINCT FROM 'number'
         OR jsonb_typeof(v_metric -> 'duration_seconds') IS DISTINCT FROM 'number'
         OR jsonb_typeof(v_metric -> 'eta_minutes') IS DISTINCT FROM 'number' THEN
        RETURN QUERY SELECT false, false, 'invalid_payout'::text;
        RETURN;
      END IF;

      v_earning := (v_metric ->> 'earning')::numeric;
      v_base_pay := (v_metric ->> 'base_pay')::numeric;
      v_return_pay := (v_metric ->> 'return_pay')::numeric;
      v_duration_num := (v_metric ->> 'duration_seconds')::numeric;
      v_eta_num := (v_metric ->> 'eta_minutes')::numeric;
      IF v_earning < 0 OR v_base_pay < 0 OR v_return_pay < 0
         OR v_duration_num < 0 OR v_duration_num > 2147483647
         OR v_duration_num <> trunc(v_duration_num)
         OR v_eta_num < 0 OR v_eta_num > 2147483647
         OR v_eta_num <> trunc(v_eta_num) THEN
        RETURN QUERY SELECT false, false, 'invalid_payout'::text;
        RETURN;
      END IF;
      v_duration_seconds := v_duration_num::integer;
      v_eta_minutes := v_eta_num::integer;

      v_expected := v_metric -> 'expected';
      IF jsonb_typeof(v_expected) IS DISTINCT FROM 'object'
         OR NOT (
           v_expected ? 'status'
           AND v_expected ? 'distance_km'
           AND v_expected ? 'duration_seconds'
           AND v_expected ? 'lat'
           AND v_expected ? 'lng'
           AND v_expected ? 'prep_deadline'
           AND v_expected ? 'eta_minutes'
           AND v_expected ? 'rider_earning'
           AND v_expected ? 'rider_base_pay'
           AND v_expected ? 'rider_return_pay'
           AND v_expected ? 'rider_peak_pay'
         )
         OR jsonb_typeof(v_expected -> 'status') IS DISTINCT FROM 'string'
         OR COALESCE(jsonb_typeof(v_expected -> 'distance_km'), '') NOT IN ('number', 'null')
         OR COALESCE(jsonb_typeof(v_expected -> 'duration_seconds'), '') NOT IN ('number', 'null')
         OR COALESCE(jsonb_typeof(v_expected -> 'lat'), '') NOT IN ('number', 'null')
         OR COALESCE(jsonb_typeof(v_expected -> 'lng'), '') NOT IN ('number', 'null')
         OR COALESCE(jsonb_typeof(v_expected -> 'prep_deadline'), '') NOT IN ('string', 'null')
         OR COALESCE(jsonb_typeof(v_expected -> 'eta_minutes'), '') NOT IN ('number', 'null')
         OR COALESCE(jsonb_typeof(v_expected -> 'rider_earning'), '') NOT IN ('number', 'null')
         OR COALESCE(jsonb_typeof(v_expected -> 'rider_base_pay'), '') NOT IN ('number', 'null')
         OR COALESCE(jsonb_typeof(v_expected -> 'rider_return_pay'), '') NOT IN ('number', 'null')
         OR COALESCE(jsonb_typeof(v_expected -> 'rider_peak_pay'), '') NOT IN ('number', 'null') THEN
        RETURN QUERY SELECT false, false, 'invalid_payout'::text;
        RETURN;
      END IF;

      v_exp_status := v_expected ->> 'status';
      v_exp_distance := CASE WHEN jsonb_typeof(v_expected -> 'distance_km') = 'number'
        THEN (v_expected ->> 'distance_km')::numeric ELSE NULL END;
      v_exp_lat := CASE WHEN jsonb_typeof(v_expected -> 'lat') = 'number'
        THEN (v_expected ->> 'lat')::double precision ELSE NULL END;
      v_exp_lng := CASE WHEN jsonb_typeof(v_expected -> 'lng') = 'number'
        THEN (v_expected ->> 'lng')::double precision ELSE NULL END;
      v_exp_earning := CASE WHEN jsonb_typeof(v_expected -> 'rider_earning') = 'number'
        THEN (v_expected ->> 'rider_earning')::numeric ELSE NULL END;
      v_exp_base := CASE WHEN jsonb_typeof(v_expected -> 'rider_base_pay') = 'number'
        THEN (v_expected ->> 'rider_base_pay')::numeric ELSE NULL END;
      v_exp_return := CASE WHEN jsonb_typeof(v_expected -> 'rider_return_pay') = 'number'
        THEN (v_expected ->> 'rider_return_pay')::numeric ELSE NULL END;
      v_exp_peak := CASE WHEN jsonb_typeof(v_expected -> 'rider_peak_pay') = 'number'
        THEN (v_expected ->> 'rider_peak_pay')::numeric ELSE NULL END;

      IF jsonb_typeof(v_expected -> 'duration_seconds') = 'number' THEN
        v_int_num := (v_expected ->> 'duration_seconds')::numeric;
        IF v_int_num <> trunc(v_int_num) OR v_int_num < 0 OR v_int_num > 2147483647 THEN
          RETURN QUERY SELECT false, false, 'invalid_payout'::text;
          RETURN;
        END IF;
        v_exp_duration := v_int_num::integer;
      ELSE
        v_exp_duration := NULL;
      END IF;
      IF jsonb_typeof(v_expected -> 'eta_minutes') = 'number' THEN
        v_int_num := (v_expected ->> 'eta_minutes')::numeric;
        IF v_int_num <> trunc(v_int_num) OR v_int_num < 0 OR v_int_num > 2147483647 THEN
          RETURN QUERY SELECT false, false, 'invalid_payout'::text;
          RETURN;
        END IF;
        v_exp_eta := v_int_num::integer;
      ELSE
        v_exp_eta := NULL;
      END IF;

      IF jsonb_typeof(v_expected -> 'prep_deadline') = 'string' THEN
        BEGIN
          v_exp_prep := (v_expected ->> 'prep_deadline')::timestamptz;
        EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
          RETURN QUERY SELECT false, false, 'invalid_payout'::text;
          RETURN;
        END;
      ELSE
        v_exp_prep := NULL;
      END IF;

      IF v_survivor.order_status IS DISTINCT FROM v_exp_status
         OR v_survivor.distance_km IS DISTINCT FROM v_exp_distance
         OR v_survivor.duration_seconds IS DISTINCT FROM v_exp_duration
         OR (v_survivor.lat IS NULL) IS DISTINCT FROM (v_exp_lat IS NULL)
         OR (v_survivor.lng IS NULL) IS DISTINCT FROM (v_exp_lng IS NULL)
         OR (v_survivor.lat IS NOT NULL AND abs(v_survivor.lat - v_exp_lat) > 1e-7)
         OR (v_survivor.lng IS NOT NULL AND abs(v_survivor.lng - v_exp_lng) > 1e-7)
         OR v_survivor.prep_deadline IS DISTINCT FROM v_exp_prep
         OR v_survivor.eta_minutes IS DISTINCT FROM v_exp_eta
         OR v_survivor.rider_earning IS DISTINCT FROM v_exp_earning
         OR v_survivor.rider_base_pay IS DISTINCT FROM v_exp_base
         OR v_survivor.rider_return_pay IS DISTINCT FROM v_exp_return
         OR v_survivor.rider_peak_pay IS DISTINCT FROM v_exp_peak THEN
        RETURN QUERY SELECT false, false, 'stale_offer'::text;
        RETURN;
      END IF;

      v_survivor_ids := array_append(v_survivor_ids, v_metric_order_id);
      v_earnings := array_append(v_earnings, v_earning);
      v_base_pays := array_append(v_base_pays, v_base_pay);
      v_return_pays := array_append(v_return_pays, v_return_pay);
      v_durations := array_append(v_durations, v_duration_seconds);
      v_etas := array_append(v_etas, v_eta_minutes);
    END LOOP;

    v_seen_count := cardinality(v_survivor_ids);
    IF v_seen_count <> v_survivor_count THEN
      RETURN QUERY SELECT false, false, 'conflict'::text;
      RETURN;
    END IF;

    -- Apply all validated survivor metrics before clearing membership. All
    -- fields are written from the validated payload (no COALESCE mixing).
    FOR v_i IN 1..v_seen_count LOOP
      UPDATE public.orders o
         SET rider_earning = v_earnings[v_i],
             rider_base_pay = v_base_pays[v_i],
             rider_return_pay = v_return_pays[v_i],
             duration_seconds = v_durations[v_i],
             eta_minutes = v_etas[v_i]
       WHERE o.id = v_survivor_ids[v_i]
         AND o.restaurant_id = p_restaurant_id
         AND o.batch_id = p_batch_id;
    END LOOP;
  END IF;

  UPDATE public.orders o
     SET batch_id = NULL,
         batch_index = NULL
   WHERE o.batch_id = p_batch_id
     AND o.restaurant_id = p_restaurant_id;

  IF v_batch_exists THEN
    DELETE FROM public.batches b
     WHERE b.id = p_batch_id
       AND b.restaurant_id = p_restaurant_id;
  END IF;

  RETURN QUERY SELECT true, true, 'normalized'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.normalize_invalid_prepickup_batch_v2(UUID, UUID, JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.normalize_invalid_prepickup_batch_v2(UUID, UUID, JSONB, BOOLEAN)
  TO service_role;

CREATE OR REPLACE FUNCTION public.normalize_invalid_prepickup_batch(
  p_restaurant_id UUID,
  p_batch_id UUID,
  p_solo_metrics JSONB DEFAULT NULL,
  p_apply BOOLEAN DEFAULT true
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_result RECORD;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'normalize_invalid_prepickup_batch: p_restaurant_id is required';
  END IF;

  SELECT *
    INTO v_result
    FROM public.normalize_invalid_prepickup_batch_v2(
      p_restaurant_id, p_batch_id, p_solo_metrics, p_apply
    );
  IF COALESCE(p_apply, false) THEN
    RETURN COALESCE(v_result.normalized, false);
  END IF;
  RETURN COALESCE(v_result.ok, false) AND v_result.reason = 'invalid';
END;
$$;

REVOKE ALL ON FUNCTION public.normalize_invalid_prepickup_batch(UUID, UUID, JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.normalize_invalid_prepickup_batch(UUID, UUID, JSONB, BOOLEAN)
  TO service_role;
