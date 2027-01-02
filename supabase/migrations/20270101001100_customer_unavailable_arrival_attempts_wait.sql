-- Ticket #214: customer-unavailable wait journey (evolution of the S3 flow).
--
-- Additive and restaurant-neutral. One authority: the existing
-- order_unreachable_reports row remains the case record; no parallel
-- customer_unavailable_cases table is introduced.
--
--   * orders store rider-recorded arrival proof (<=60s DB clock, <=200m);
--   * order_unreachable_call_attempts is the per-order call-attempt ledger;
--   * reports gain an explicit 7-minute wait window (previously five minutes),
--     outcome/evidence/dispute/return columns for #216/#217;
--   * legacy open reports are migrated coherently to the 7-minute window and
--     their call timestamps backfilled into the ledger;
--   * tenant-scoped RPCs: record_customer_arrival,
--     record_customer_call_attempt, start_customer_unavailable_wait,
--     get_customer_unavailable_case;
--   * a terminal-order trigger auto-closes open cases on delivered/cancelled.

-- ---------------------------------------------------------------------------
-- 1. Arrival proof on orders.
-- ---------------------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS customer_arrival_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS customer_arrival_lat DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS customer_arrival_lng DOUBLE PRECISION;

-- Optional per-tenant urgent-alert template overrides (fallback: env).
ALTER TABLE public.restaurant_settings_v2
  ADD COLUMN IF NOT EXISTS customer_unavailable_alert_template_name TEXT,
  ADD COLUMN IF NOT EXISTS customer_unavailable_alert_template_lang TEXT;

-- ---------------------------------------------------------------------------
-- 2. Call-attempt ledger (tenant-owned, service_role only).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_unreachable_call_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  report_id UUID REFERENCES public.order_unreachable_reports(id) ON DELETE SET NULL,
  rider_id UUID NOT NULL REFERENCES public.riders(id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL CHECK (sequence >= 1),
  attempted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_order_unreachable_call_attempts_order_sequence UNIQUE (order_id, sequence)
);

CREATE INDEX IF NOT EXISTS idx_order_unreachable_call_attempts_tenant_order
  ON public.order_unreachable_call_attempts (restaurant_id, order_id, sequence);

CREATE INDEX IF NOT EXISTS idx_order_unreachable_call_attempts_rider_order
  ON public.order_unreachable_call_attempts (order_id, rider_id, attempted_at);

ALTER TABLE public.order_unreachable_call_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.order_unreachable_call_attempts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.order_unreachable_call_attempts TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Evolve the report/case record.
-- ---------------------------------------------------------------------------
ALTER TABLE public.order_unreachable_reports
  ADD COLUMN IF NOT EXISTS wait_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS wait_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS declared_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS outcome TEXT,
  ADD COLUMN IF NOT EXISTS evidence_object_path TEXT,
  ADD COLUMN IF NOT EXISTS evidence_content_type TEXT,
  ADD COLUMN IF NOT EXISTS evidence_size_bytes BIGINT,
  ADD COLUMN IF NOT EXISTS evidence_uploaded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS evidence_purged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS dispute_status TEXT NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS dispute_opened_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS dispute_closed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refund_amount NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS return_id UUID REFERENCES public.order_returns(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'order_unreachable_reports_wait_window_check'
  ) THEN
    ALTER TABLE public.order_unreachable_reports
      ADD CONSTRAINT order_unreachable_reports_wait_window_check
      CHECK (
        (wait_started_at IS NULL AND wait_expires_at IS NULL)
        OR (
          wait_started_at IS NOT NULL
          AND wait_expires_at IS NOT NULL
          AND wait_expires_at = wait_started_at + interval '7 minutes'
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'order_unreachable_reports_outcome_check'
  ) THEN
    ALTER TABLE public.order_unreachable_reports
      ADD CONSTRAINT order_unreachable_reports_outcome_check
      CHECK (outcome IS NULL OR outcome IN ('customer_unavailable', 'delivered', 'cancelled'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'order_unreachable_reports_dispute_status_check'
  ) THEN
    ALTER TABLE public.order_unreachable_reports
      ADD CONSTRAINT order_unreachable_reports_dispute_status_check
      CHECK (dispute_status IN ('none', 'open', 'closed'));
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_order_unreachable_reports_tenant_wait
  ON public.order_unreachable_reports (restaurant_id, wait_expires_at)
  WHERE wait_started_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. Backfill the call-attempt ledger from legacy report timestamps.
-- ---------------------------------------------------------------------------
WITH raw_attempts AS (
  SELECT r.restaurant_id,
         r.order_id,
         r.id AS report_id,
         r.rider_id,
         v.ts AS attempted_at
    FROM public.order_unreachable_reports r
    CROSS JOIN LATERAL (
      VALUES (r.first_call_at), (r.retry_call_at)
    ) AS v(ts)
   WHERE v.ts IS NOT NULL
),
ordered AS (
  SELECT raw_attempts.*,
         row_number() OVER (
           PARTITION BY raw_attempts.order_id
           ORDER BY raw_attempts.attempted_at, raw_attempts.report_id
         ) AS seq
    FROM raw_attempts
)
INSERT INTO public.order_unreachable_call_attempts
  (restaurant_id, order_id, report_id, rider_id, sequence, attempted_at)
SELECT restaurant_id, order_id, report_id, rider_id, seq, attempted_at
  FROM ordered
ON CONFLICT (order_id, sequence) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 5. Migrate open reported unreachable rows to the explicit 7-minute window.
--    Old flow anchored on first_call_at and auto-cancelled after 5 minutes.
--    New flow: 7 minutes from wait start, never auto-cancelled. Already-aged
--    rows are clamped so their wait has just elapsed and can be declared once
--    arrival/attempt/evidence rules are satisfied (#217).
-- ---------------------------------------------------------------------------
UPDATE public.order_unreachable_reports
   SET wait_started_at = GREATEST(
         COALESCE(first_call_at, reported_at),
         now() - interval '7 minutes'
       ),
       wait_expires_at = GREATEST(
         COALESCE(first_call_at, reported_at),
         now() - interval '7 minutes'
       ) + interval '7 minutes',
       cancel_due_at = GREATEST(
         COALESCE(first_call_at, reported_at),
         now() - interval '7 minutes'
       ) + interval '7 minutes'
 WHERE status = 'open'
   AND report_kind = 'unreachable'
   AND reported_at IS NOT NULL
   AND wait_started_at IS NULL;

-- ---------------------------------------------------------------------------
-- 6. record_customer_arrival — DB-clock arrival proof.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_customer_arrival(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID
) RETURNS TABLE (
  result TEXT,
  reason TEXT,
  arrival_at TIMESTAMPTZ,
  arrival_lat DOUBLE PRECISION,
  arrival_lng DOUBLE PRECISION
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_order RECORD;
  v_rider RECORD;
  v_lat DOUBLE PRECISION;
  v_lng DOUBLE PRECISION;
  v_distance DOUBLE PRECISION;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'record_customer_arrival: p_restaurant_id is required';
  END IF;

  SELECT o.rider_id, o.order_status, o.pickup_otp_verified_at, o.lat, o.lng,
         o.customer_arrival_at, o.customer_arrival_lat, o.customer_arrival_lng
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_found'::TEXT,
                        NULL::TIMESTAMPTZ, NULL::DOUBLE PRECISION, NULL::DOUBLE PRECISION;
    RETURN;
  END IF;

  IF v_order.rider_id IS DISTINCT FROM p_rider_id
     OR NOT EXISTS (
       SELECT 1 FROM public.rider_memberships m
        WHERE m.rider_id = p_rider_id
          AND m.restaurant_id = p_restaurant_id
          AND m.status = 'active'
     ) THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_assigned'::TEXT,
                        NULL::TIMESTAMPTZ, NULL::DOUBLE PRECISION, NULL::DOUBLE PRECISION;
    RETURN;
  END IF;

  IF v_order.order_status IS DISTINCT FROM 'out_for_delivery' THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_out_for_delivery'::TEXT,
                        NULL::TIMESTAMPTZ, NULL::DOUBLE PRECISION, NULL::DOUBLE PRECISION;
    RETURN;
  END IF;

  IF v_order.pickup_otp_verified_at IS NULL THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'pickup_unverified'::TEXT,
                        NULL::TIMESTAMPTZ, NULL::DOUBLE PRECISION, NULL::DOUBLE PRECISION;
    RETURN;
  END IF;

  -- Idempotent: a repeat returns the original arrival proof unchanged.
  IF v_order.customer_arrival_at IS NOT NULL THEN
    RETURN QUERY SELECT 'ok'::TEXT, NULL::TEXT, v_order.customer_arrival_at,
                        v_order.customer_arrival_lat, v_order.customer_arrival_lng;
    RETURN;
  END IF;

  SELECT r.current_location, r.location_updated_at
    INTO v_rider
    FROM public.riders r
   WHERE r.id = p_rider_id;

  IF NOT FOUND
     OR v_rider.current_location IS NULL
     OR v_rider.location_updated_at IS NULL THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'location_unavailable'::TEXT,
                        NULL::TIMESTAMPTZ, NULL::DOUBLE PRECISION, NULL::DOUBLE PRECISION;
    RETURN;
  END IF;

  IF v_rider.location_updated_at < v_now - interval '60 seconds' THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'stale_location'::TEXT,
                        NULL::TIMESTAMPTZ, NULL::DOUBLE PRECISION, NULL::DOUBLE PRECISION;
    RETURN;
  END IF;

  BEGIN
    v_lat := (v_rider.current_location ->> 'lat')::DOUBLE PRECISION;
    v_lng := (v_rider.current_location ->> 'lng')::DOUBLE PRECISION;
  EXCEPTION WHEN OTHERS THEN
    v_lat := NULL;
    v_lng := NULL;
  END;

  IF v_lat IS NULL OR v_lng IS NULL
     OR v_lat < -90 OR v_lat > 90 OR v_lng < -180 OR v_lng > 180
     OR v_order.lat IS NULL OR v_order.lng IS NULL THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'location_unavailable'::TEXT,
                        NULL::TIMESTAMPTZ, NULL::DOUBLE PRECISION, NULL::DOUBLE PRECISION;
    RETURN;
  END IF;

  v_distance := 6371 * 2 * asin(sqrt(
    power(sin(radians((v_lat - v_order.lat) / 2)), 2)
    + cos(radians(v_order.lat)) * cos(radians(v_lat))
      * power(sin(radians((v_lng - v_order.lng) / 2)), 2)
  ));

  IF v_distance > 0.2 THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'outside_tolerance'::TEXT,
                        NULL::TIMESTAMPTZ, NULL::DOUBLE PRECISION, NULL::DOUBLE PRECISION;
    RETURN;
  END IF;

  UPDATE public.orders o
     SET customer_arrival_at = v_now,
         customer_arrival_lat = v_lat,
         customer_arrival_lng = v_lng
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
     AND o.customer_arrival_at IS NULL;

  RETURN QUERY SELECT 'ok'::TEXT, NULL::TEXT, v_now, v_lat, v_lng;
END;
$$;

ALTER FUNCTION public.record_customer_arrival(UUID, UUID, UUID)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.record_customer_arrival(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_customer_arrival(UUID, UUID, UUID)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 7. record_customer_call_attempt — per-order sequence ledger + legacy mirror.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_customer_call_attempt(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID
) RETURNS TABLE (
  result TEXT,
  reason TEXT,
  attempt_id UUID,
  sequence INTEGER,
  attempted_at TIMESTAMPTZ,
  attempt_count INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_order RECORD;
  v_report RECORD;
  v_has_report BOOLEAN;
  v_seq INTEGER;
  v_attempt_id UUID;
  v_attempted_at TIMESTAMPTZ;
  v_count INTEGER;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'record_customer_call_attempt: p_restaurant_id is required';
  END IF;

  SELECT o.rider_id, o.order_status, o.pickup_otp_verified_at, o.batch_id, o.batch_index
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_found'::TEXT,
                        NULL::UUID, NULL::INTEGER, NULL::TIMESTAMPTZ, NULL::INTEGER;
    RETURN;
  END IF;

  IF v_order.rider_id IS DISTINCT FROM p_rider_id
     OR NOT EXISTS (
       SELECT 1 FROM public.rider_memberships m
        WHERE m.rider_id = p_rider_id
          AND m.restaurant_id = p_restaurant_id
          AND m.status = 'active'
     ) THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_assigned'::TEXT,
                        NULL::UUID, NULL::INTEGER, NULL::TIMESTAMPTZ, NULL::INTEGER;
    RETURN;
  END IF;

  IF v_order.order_status IS DISTINCT FROM 'out_for_delivery' THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_out_for_delivery'::TEXT,
                        NULL::UUID, NULL::INTEGER, NULL::TIMESTAMPTZ, NULL::INTEGER;
    RETURN;
  END IF;

  IF v_order.pickup_otp_verified_at IS NULL THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'pickup_unverified'::TEXT,
                        NULL::UUID, NULL::INTEGER, NULL::TIMESTAMPTZ, NULL::INTEGER;
    RETURN;
  END IF;

  SELECT r.*
    INTO v_report
    FROM public.order_unreachable_reports r
   WHERE r.order_id = p_order_id
     AND r.restaurant_id = p_restaurant_id
     AND r.status = 'open'
   FOR UPDATE;
  v_has_report := FOUND;

  IF NOT v_has_report THEN
    INSERT INTO public.order_unreachable_reports AS r (
      restaurant_id, order_id, rider_id, batch_id, batch_index,
      report_kind, status, first_call_at
    ) VALUES (
      p_restaurant_id, p_order_id, p_rider_id, v_order.batch_id, v_order.batch_index,
      'unreachable', 'open', v_now
    )
    RETURNING r.* INTO v_report;
    v_has_report := true;
  END IF;

  SELECT COALESCE(MAX(a.sequence), 0) + 1
    INTO v_seq
    FROM public.order_unreachable_call_attempts a
   WHERE a.order_id = p_order_id
     AND a.restaurant_id = p_restaurant_id;

  INSERT INTO public.order_unreachable_call_attempts AS a (
    restaurant_id, order_id, report_id, rider_id, sequence, attempted_at
  ) VALUES (
    p_restaurant_id, p_order_id, v_report.id, p_rider_id, v_seq, v_now
  )
  RETURNING a.id, a.attempted_at INTO v_attempt_id, v_attempted_at;

  -- Mirror legacy first/retry call columns on the single authority row.
  UPDATE public.order_unreachable_reports r
     SET first_call_at = COALESCE(r.first_call_at, v_now),
         retry_call_at = CASE
           WHEN r.first_call_at IS NOT NULL THEN COALESCE(r.retry_call_at, v_now)
           ELSE r.retry_call_at
         END
   WHERE r.id = v_report.id;

  SELECT count(*)::INTEGER
    INTO v_count
    FROM public.order_unreachable_call_attempts a
   WHERE a.order_id = p_order_id
     AND a.restaurant_id = p_restaurant_id;

  RETURN QUERY SELECT 'recorded'::TEXT, NULL::TEXT, v_attempt_id, v_seq,
                      v_attempted_at, v_count;
END;
$$;

ALTER FUNCTION public.record_customer_call_attempt(UUID, UUID, UUID)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.record_customer_call_attempt(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_customer_call_attempt(UUID, UUID, UUID)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 8. start_customer_unavailable_wait — one idempotent DB-clocked wait.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.start_customer_unavailable_wait(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID
) RETURNS TABLE (
  result TEXT,
  reason TEXT,
  case_id UUID,
  status TEXT,
  outcome TEXT,
  wait_started_at TIMESTAMPTZ,
  wait_expires_at TIMESTAMPTZ,
  declared_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  alert_outbox_id UUID,
  alert_status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now TIMESTAMPTZ := now();
  v_order RECORD;
  v_existing RECORD;
  v_report RECORD;
  v_has_open BOOLEAN;
  v_attempt_count INTEGER;
  v_first_call TIMESTAMPTZ;
  v_wait_start TIMESTAMPTZ;
  v_wait_expires TIMESTAMPTZ;
  v_case_id UUID;
  v_alert_id UUID;
  v_alert_status TEXT;
  v_case_status TEXT;
  v_case_outcome TEXT;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'start_customer_unavailable_wait: p_restaurant_id is required';
  END IF;

  SELECT o.rider_id, o.order_status, o.pickup_otp_verified_at, o.batch_id, o.batch_index,
         o.customer_arrival_at
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_found'::TEXT, NULL::UUID, NULL::TEXT,
                        NULL::TEXT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ,
                        NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  IF v_order.rider_id IS DISTINCT FROM p_rider_id
     OR NOT EXISTS (
       SELECT 1 FROM public.rider_memberships m
        WHERE m.rider_id = p_rider_id
          AND m.restaurant_id = p_restaurant_id
          AND m.status = 'active'
     ) THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_assigned'::TEXT, NULL::UUID, NULL::TEXT,
                        NULL::TEXT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ,
                        NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  -- One wait per order: an existing wait case is returned unchanged (no clock
  -- restart), even if it has since been declared/resolved.
  SELECT r.*
    INTO v_existing
    FROM public.order_unreachable_reports r
   WHERE r.order_id = p_order_id
     AND r.restaurant_id = p_restaurant_id
     AND r.wait_started_at IS NOT NULL
   ORDER BY r.created_at DESC
   LIMIT 1
   FOR UPDATE;

  IF FOUND THEN
    SELECT w.id, w.status
      INTO v_alert_id, v_alert_status
      FROM public.whatsapp_outbox w
     WHERE w.order_id = p_order_id
       AND w.restaurant_id = p_restaurant_id
       AND w.event_type = 'customer_unavailable_alert'
     LIMIT 1;

    v_case_status := CASE
      WHEN v_existing.declared_at IS NOT NULL THEN 'declared'
      WHEN v_existing.status = 'open' THEN 'active'
      ELSE 'resolved'
    END;
    v_case_outcome := COALESCE(
      v_existing.outcome,
      CASE WHEN v_existing.declared_at IS NOT NULL THEN 'customer_unavailable' ELSE NULL END
    );

    RETURN QUERY SELECT 'existing'::TEXT, NULL::TEXT, v_existing.id, v_case_status,
                        v_case_outcome, v_existing.wait_started_at, v_existing.wait_expires_at,
                        v_existing.declared_at, v_existing.resolved_at, v_alert_id, v_alert_status;
    RETURN;
  END IF;

  IF v_order.order_status IS DISTINCT FROM 'out_for_delivery' THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_out_for_delivery'::TEXT, NULL::UUID, NULL::TEXT,
                        NULL::TEXT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ,
                        NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  IF v_order.pickup_otp_verified_at IS NULL THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'pickup_unverified'::TEXT, NULL::UUID, NULL::TEXT,
                        NULL::TEXT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ,
                        NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  IF v_order.customer_arrival_at IS NULL THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'arrival_required'::TEXT, NULL::UUID, NULL::TEXT,
                        NULL::TEXT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ,
                        NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  SELECT count(*)::INTEGER, MIN(a.attempted_at)
    INTO v_attempt_count, v_first_call
    FROM public.order_unreachable_call_attempts a
   WHERE a.order_id = p_order_id
     AND a.restaurant_id = p_restaurant_id;

  IF COALESCE(v_attempt_count, 0) < 1 THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'attempt_required'::TEXT, NULL::UUID, NULL::TEXT,
                        NULL::TEXT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ,
                        NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  SELECT r.*
    INTO v_report
    FROM public.order_unreachable_reports r
   WHERE r.order_id = p_order_id
     AND r.restaurant_id = p_restaurant_id
     AND r.status = 'open'
   FOR UPDATE;
  v_has_open := FOUND;

  IF v_has_open AND v_report.report_kind = 'refused' THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'refused_case_active'::TEXT, NULL::UUID, NULL::TEXT,
                        NULL::TEXT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ,
                        NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  v_wait_start := v_now;
  v_wait_expires := v_now + interval '7 minutes';

  IF v_has_open THEN
    UPDATE public.order_unreachable_reports r
       SET report_kind = 'unreachable',
           reported_at = COALESCE(r.reported_at, v_now),
           first_call_at = COALESCE(r.first_call_at, v_first_call, v_now),
           wait_started_at = v_wait_start,
           wait_expires_at = v_wait_expires,
           cancel_due_at = v_wait_expires
     WHERE r.id = v_report.id
     RETURNING r.id INTO v_case_id;
  ELSE
    INSERT INTO public.order_unreachable_reports AS r (
      restaurant_id, order_id, rider_id, batch_id, batch_index,
      report_kind, status, first_call_at, reported_at, report_lat, report_lng,
      wait_started_at, wait_expires_at, cancel_due_at
    ) VALUES (
      p_restaurant_id, p_order_id, p_rider_id, v_order.batch_id, v_order.batch_index,
      'unreachable', 'open', COALESCE(v_first_call, v_now), v_now, NULL, NULL,
      v_wait_start, v_wait_expires, v_wait_expires
    )
    RETURNING r.id INTO v_case_id;
  END IF;

  -- Urgent WhatsApp alert row. Exception-safe: alert enqueue failure must never
  -- roll back or block the wait/delivery path.
  BEGIN
    INSERT INTO public.whatsapp_outbox (
      restaurant_id, order_id, event_type, status, next_attempt_at
    ) VALUES (
      p_restaurant_id, p_order_id, 'customer_unavailable_alert', 'pending', v_now
    )
    ON CONFLICT (order_id, event_type) DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'customer_unavailable_alert enqueue failed for order %: %', p_order_id, SQLERRM;
  END;

  SELECT w.id, w.status
    INTO v_alert_id, v_alert_status
    FROM public.whatsapp_outbox w
   WHERE w.order_id = p_order_id
     AND w.restaurant_id = p_restaurant_id
     AND w.event_type = 'customer_unavailable_alert'
   LIMIT 1;

  RETURN QUERY SELECT 'started'::TEXT, NULL::TEXT, v_case_id, 'active'::TEXT,
                      NULL::TEXT, v_wait_start, v_wait_expires,
                      NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ, v_alert_id, v_alert_status;
END;
$$;

ALTER FUNCTION public.start_customer_unavailable_wait(UUID, UUID, UUID)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.start_customer_unavailable_wait(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_customer_unavailable_wait(UUID, UUID, UUID)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 9. get_customer_unavailable_case — tenant-scoped read for dashboard/tracker.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_customer_unavailable_case(
  p_restaurant_id UUID,
  p_order_id UUID
) RETURNS TABLE (
  report_id UUID,
  status TEXT,
  outcome TEXT,
  wait_started_at TIMESTAMPTZ,
  wait_expires_at TIMESTAMPTZ,
  declared_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  resolved_by TEXT,
  resolution_note TEXT,
  alert_status TEXT,
  alert_sent_at TIMESTAMPTZ,
  alert_error TEXT,
  attempt_count INTEGER,
  last_attempt_at TIMESTAMPTZ,
  evidence_uploaded_at TIMESTAMPTZ,
  evidence_purged_at TIMESTAMPTZ,
  dispute_status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_report RECORD;
  v_alert RECORD;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'get_customer_unavailable_case: p_restaurant_id is required';
  END IF;

  SELECT r.*
    INTO v_report
    FROM public.order_unreachable_reports r
   WHERE r.order_id = p_order_id
     AND r.restaurant_id = p_restaurant_id
     AND r.wait_started_at IS NOT NULL
   ORDER BY r.created_at DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT w.status, w.sent_at, w.last_error
    INTO v_alert
    FROM public.whatsapp_outbox w
   WHERE w.order_id = p_order_id
     AND w.restaurant_id = p_restaurant_id
     AND w.event_type = 'customer_unavailable_alert'
   LIMIT 1;

  RETURN QUERY
  SELECT v_report.id,
         CASE
           WHEN v_report.declared_at IS NOT NULL THEN 'declared'
           WHEN v_report.status = 'open' THEN 'active'
           ELSE 'resolved'
         END,
         COALESCE(
           v_report.outcome,
           CASE WHEN v_report.declared_at IS NOT NULL THEN 'customer_unavailable' ELSE NULL END
         ),
         v_report.wait_started_at,
         v_report.wait_expires_at,
         v_report.declared_at,
         v_report.resolved_at,
         v_report.resolved_by,
         v_report.resolution_note,
         v_alert.status,
         v_alert.sent_at,
         v_alert.last_error,
         (SELECT count(*)::INTEGER
            FROM public.order_unreachable_call_attempts a
           WHERE a.order_id = p_order_id
             AND a.restaurant_id = p_restaurant_id),
         (SELECT MAX(a.attempted_at)
            FROM public.order_unreachable_call_attempts a
           WHERE a.order_id = p_order_id
             AND a.restaurant_id = p_restaurant_id),
         v_report.evidence_uploaded_at,
         v_report.evidence_purged_at,
         v_report.dispute_status;
END;
$$;

ALTER FUNCTION public.get_customer_unavailable_case(UUID, UUID)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.get_customer_unavailable_case(UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_customer_unavailable_case(UUID, UUID)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 10. Terminal-order auto-close. Delivery/customer/admin cancellation closes
--     any still-open case without money movement.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.close_customer_unavailable_case_on_terminal()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.order_status IN ('delivered', 'cancelled')
     AND OLD.order_status IS DISTINCT FROM NEW.order_status THEN
    UPDATE public.order_unreachable_reports r
       SET status = 'owner_resolved',
           outcome = NEW.order_status,
           resolved_at = COALESCE(r.resolved_at, now()),
           resolved_by = COALESCE(r.resolved_by, 'system'),
           resolution_note = COALESCE(r.resolution_note, 'order_' || NEW.order_status)
     WHERE r.order_id = NEW.id
       AND r.restaurant_id = NEW.restaurant_id
       AND r.status = 'open';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_close_customer_unavailable_case_on_terminal ON public.orders;
CREATE TRIGGER trg_close_customer_unavailable_case_on_terminal
  AFTER UPDATE OF order_status
  ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.close_customer_unavailable_case_on_terminal();
