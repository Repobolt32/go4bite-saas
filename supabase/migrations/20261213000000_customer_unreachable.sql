-- S3: COD prepaid-only and customer-unreachable.
--
-- Additive and restaurant-neutral. The slice adds:
--   * per-tenant COD and leave-at-door policy columns;
--   * per-tenant, per-phone prepaid-only flags on customers;
--   * leave-at-door proof columns on orders;
--   * a start clock column on returns (a batch return waits for its survivor);
--   * the tenant-owned order_unreachable_reports audit table;
--   * tenant-asserting RPCs for the rider call/report protocol and the atomic
--     customer-caused cancellation.
--
-- No table/column is dropped and no tenant id, slug, or coordinate is baked in.

-- ---------------------------------------------------------------------------
-- 1. Tenant policy: COD is a tenant setting, leave-at-door is off by default.
-- ---------------------------------------------------------------------------
ALTER TABLE public.restaurant_settings_v2
  ADD COLUMN IF NOT EXISTS cod_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE public.restaurant_settings_v2
  ADD COLUMN IF NOT EXISTS leave_at_door_enabled BOOLEAN NOT NULL DEFAULT false;

-- ---------------------------------------------------------------------------
-- 2. Prepaid-only is per (tenant, phone). The existing customer upsert trigger
--    only updates name, address, and order count, so these survive a new order.
-- ---------------------------------------------------------------------------
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS prepaid_only BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS prepaid_only_at TIMESTAMPTZ;
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS prepaid_only_order_id UUID;
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS prepaid_only_reset_at TIMESTAMPTZ;
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS prepaid_only_reset_by TEXT;

CREATE INDEX IF NOT EXISTS idx_customers_tenant_prepaid_only
  ON public.customers (restaurant_id, prepaid_only)
  WHERE prepaid_only = true;

-- ---------------------------------------------------------------------------
-- 3. Leave-at-door proof on the order. Time, coordinates, and rider identity
--    are the v1 evidence; there is no photo requirement.
-- ---------------------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS leave_at_door_at TIMESTAMPTZ;
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS leave_at_door_lat DOUBLE PRECISION;
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS leave_at_door_lng DOUBLE PRECISION;

-- ---------------------------------------------------------------------------
-- 4. Return clock. A batch stop cancelled while its survivor is still out for
--    delivery starts its two-hour clock only when the survivor is delivered.
--    NULL means "not started yet"; every pre-existing row is backfilled from
--    created_at so historical returns keep their original deadline.
-- ---------------------------------------------------------------------------
ALTER TABLE public.order_returns
  ADD COLUMN IF NOT EXISTS clock_started_at TIMESTAMPTZ;

UPDATE public.order_returns
   SET clock_started_at = created_at
 WHERE clock_started_at IS NULL;

ALTER TABLE public.order_returns
  ALTER COLUMN clock_started_at SET DEFAULT now();

CREATE OR REPLACE FUNCTION public.force_close_stale_returns(p_timeout_minutes INTEGER DEFAULT 20)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_count INTEGER;
  v_reason CONSTANT TEXT := 'System force-close: handback not confirmed within timeout';
BEGIN
  UPDATE public.order_returns
  SET status = 'force_closed',
      force_closed_at = now(),
      confirmed_by = COALESCE(confirmed_by, 'system_force_close'),
      confirmed_at = COALESCE(confirmed_at, now()),
      force_close_reason = COALESCE(force_close_reason, v_reason),
      notes = COALESCE(notes, v_reason)
  WHERE status = 'pending'
    -- A NULL clock means the return is waiting for a batch survivor; it must
    -- never be force-closed on the cancellation timestamp alone.
    AND clock_started_at IS NOT NULL
    AND clock_started_at < now() - (COALESCE(p_timeout_minutes, 20) || ' minutes')::INTERVAL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.force_close_stale_returns(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.force_close_stale_returns(INTEGER) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. The unreachable/refused report. One OPEN report per order (a call tap
--    opens the row before the formal report so the five-minute wait starts at
--    the call, not at the report). Deny-all for public roles, service_role only.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.order_unreachable_reports (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id             UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  order_id                  UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  rider_id                  UUID NOT NULL REFERENCES public.riders(id) ON DELETE RESTRICT,
  batch_id                  UUID,
  batch_index               INTEGER,
  report_kind               TEXT NOT NULL DEFAULT 'unreachable'
                              CHECK (report_kind IN ('unreachable','refused')),
  status                    TEXT NOT NULL DEFAULT 'open'
                              CHECK (status IN ('open','reached','cancelled','leave_at_door','owner_resolved')),
  first_call_at             TIMESTAMPTZ,
  first_call_lat            DOUBLE PRECISION,
  first_call_lng            DOUBLE PRECISION,
  reported_at               TIMESTAMPTZ,
  report_lat                DOUBLE PRECISION,
  report_lng                DOUBLE PRECISION,
  retry_call_at             TIMESTAMPTZ,
  retry_call_lat            DOUBLE PRECISION,
  retry_call_lng            DOUBLE PRECISION,
  cancel_due_at             TIMESTAMPTZ,
  leave_at_door_authorized_at TIMESTAMPTZ,
  leave_at_door_authorized_by TEXT,
  resolved_at               TIMESTAMPTZ,
  resolved_by               TEXT,
  resolution_note           TEXT,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS order_unreachable_reports_one_open_per_order
  ON public.order_unreachable_reports (order_id)
  WHERE status = 'open';

CREATE INDEX IF NOT EXISTS idx_order_unreachable_reports_tenant_status
  ON public.order_unreachable_reports (restaurant_id, status);

CREATE INDEX IF NOT EXISTS idx_order_unreachable_reports_due
  ON public.order_unreachable_reports (restaurant_id, cancel_due_at)
  WHERE status = 'open';

ALTER TABLE public.order_unreachable_reports ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Service role manages order unreachable reports"
  ON public.order_unreachable_reports;
CREATE POLICY "Service role manages order unreachable reports"
  ON public.order_unreachable_reports FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');
REVOKE ALL ON public.order_unreachable_reports FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.order_unreachable_reports TO service_role;

DROP TRIGGER IF EXISTS update_order_unreachable_reports_updated_at
  ON public.order_unreachable_reports;
CREATE TRIGGER update_order_unreachable_reports_updated_at
  BEFORE UPDATE ON public.order_unreachable_reports
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- ---------------------------------------------------------------------------
-- 6. Shared guard: an order can be acted on only when the caller's rider owns
--    it at the tenant and is an active member there. Returns the locked order.
--    (Inlined in each RPC; kept as documentation of the asserted invariants.)
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- 7. Call tap. A first call opens the report row in a "call only" state
--    (reported_at NULL) so the wait can start before the formal report and no
--    separate call ledger is needed. A repeat call is inert.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_customer_call(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_lat DOUBLE PRECISION,
  p_lng DOUBLE PRECISION,
  p_is_retry BOOLEAN DEFAULT FALSE
) RETURNS TABLE (
  status TEXT,
  report_id UUID,
  first_call_at TIMESTAMPTZ,
  retry_call_at TIMESTAMPTZ,
  cancel_due_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_report RECORD;
  v_report_id UUID;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'record_customer_call: p_restaurant_id is required';
  END IF;

  SELECT o.rider_id, o.order_status, o.batch_id, o.batch_index
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_order.rider_id IS DISTINCT FROM p_rider_id
     OR v_order.order_status IS DISTINCT FROM 'out_for_delivery'
     OR NOT EXISTS (
       SELECT 1 FROM public.rider_memberships m
        WHERE m.rider_id = p_rider_id
          AND m.restaurant_id = p_restaurant_id
          AND m.status = 'active'
     ) THEN
    RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, NULL::TIMESTAMPTZ,
                        NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF p_is_retry THEN
    SELECT * INTO v_report
      FROM public.order_unreachable_reports r
     WHERE r.order_id = p_order_id
       AND r.restaurant_id = p_restaurant_id
       AND r.status = 'open'
       AND r.reported_at IS NOT NULL
     FOR UPDATE;

    IF NOT FOUND THEN
      RETURN QUERY SELECT 'no_report'::TEXT, NULL::UUID, NULL::TIMESTAMPTZ,
                          NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;

    UPDATE public.order_unreachable_reports
       SET retry_call_at = COALESCE(retry_call_at, now()),
           retry_call_lat = COALESCE(retry_call_lat, p_lat),
           retry_call_lng = COALESCE(retry_call_lng, p_lng)
     WHERE id = v_report.id;

    RETURN QUERY SELECT 'ok'::TEXT, v_report.id, v_report.first_call_at,
                        (SELECT r.retry_call_at FROM public.order_unreachable_reports r WHERE r.id = v_report.id),
                        v_report.cancel_due_at;
    RETURN;
  END IF;

  SELECT * INTO v_report
    FROM public.order_unreachable_reports r
   WHERE r.order_id = p_order_id
     AND r.restaurant_id = p_restaurant_id
     AND r.status = 'open'
   FOR UPDATE;

  IF FOUND THEN
    UPDATE public.order_unreachable_reports
       SET first_call_at = COALESCE(first_call_at, now()),
           first_call_lat = COALESCE(first_call_lat, p_lat),
           first_call_lng = COALESCE(first_call_lng, p_lng)
     WHERE id = v_report.id;

    RETURN QUERY SELECT 'ok'::TEXT, v_report.id,
                        (SELECT r.first_call_at FROM public.order_unreachable_reports r WHERE r.id = v_report.id),
                        v_report.retry_call_at, v_report.cancel_due_at;
    RETURN;
  END IF;

  INSERT INTO public.order_unreachable_reports (
    restaurant_id, order_id, rider_id, batch_id, batch_index,
    report_kind, status, first_call_at, first_call_lat, first_call_lng
  ) VALUES (
    p_restaurant_id, p_order_id, p_rider_id, v_order.batch_id, v_order.batch_index,
    'unreachable', 'open', now(), p_lat, p_lng
  )
  RETURNING id INTO v_report_id;

  RETURN QUERY SELECT 'ok'::TEXT, v_report_id,
                      (SELECT r.first_call_at FROM public.order_unreachable_reports r WHERE r.id = v_report_id),
                      NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
END;
$$;

ALTER FUNCTION public.record_customer_call(UUID, UUID, UUID, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.record_customer_call(UUID, UUID, UUID, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_customer_call(UUID, UUID, UUID, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 8. Report. Unreachable requires a first call and opens the five-minute wait;
--    a batch stop 1 gets no deadline (the survivor is served first); a refusal
--    opens no wait and is resolved by the owner.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.open_unreachable_report(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_kind TEXT,
  p_lat DOUBLE PRECISION,
  p_lng DOUBLE PRECISION
) RETURNS TABLE (
  status TEXT,
  report_id UUID,
  report_kind TEXT,
  first_call_at TIMESTAMPTZ,
  reported_at TIMESTAMPTZ,
  cancel_due_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_report RECORD;
  v_kind TEXT;
  v_due TIMESTAMPTZ;
  v_has_survivor BOOLEAN;
  v_had_report BOOLEAN;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'open_unreachable_report: p_restaurant_id is required';
  END IF;

  v_kind := lower(btrim(COALESCE(p_kind, '')));
  IF v_kind NOT IN ('unreachable', 'refused') THEN
    RETURN QUERY SELECT 'invalid_kind'::TEXT, NULL::UUID, v_kind, NULL::TIMESTAMPTZ,
                        NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  SELECT o.rider_id, o.order_status, o.batch_id, o.batch_index
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_order.rider_id IS DISTINCT FROM p_rider_id
     OR v_order.order_status IS DISTINCT FROM 'out_for_delivery'
     OR NOT EXISTS (
       SELECT 1 FROM public.rider_memberships m
        WHERE m.rider_id = p_rider_id
          AND m.restaurant_id = p_restaurant_id
          AND m.status = 'active'
     ) THEN
    RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, v_kind, NULL::TIMESTAMPTZ,
                        NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  SELECT * INTO v_report
    FROM public.order_unreachable_reports r
   WHERE r.order_id = p_order_id
     AND r.restaurant_id = p_restaurant_id
     AND r.status = 'open'
   FOR UPDATE;
  v_had_report := FOUND;

  IF v_had_report AND v_report.reported_at IS NOT NULL THEN
    RETURN QUERY SELECT 'already_open'::TEXT, v_report.id, v_report.report_kind,
                        v_report.first_call_at, v_report.reported_at, v_report.cancel_due_at;
    RETURN;
  END IF;

  IF v_kind = 'unreachable' THEN
    IF NOT v_had_report OR v_report.first_call_at IS NULL THEN
      RETURN QUERY SELECT 'no_call'::TEXT, NULL::UUID, v_kind, NULL::TIMESTAMPTZ,
                          NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
      RETURN;
    END IF;
  END IF;

  v_has_survivor :=
    v_order.batch_id IS NOT NULL
    AND COALESCE(v_order.batch_index, 0) = 1
    AND EXISTS (
      SELECT 1 FROM public.orders s
       WHERE s.batch_id = v_order.batch_id
         AND s.restaurant_id = p_restaurant_id
         AND s.batch_index = 2
    );

  v_due := CASE
    WHEN v_kind = 'refused' THEN NULL
    WHEN v_has_survivor THEN NULL
    ELSE COALESCE(v_report.first_call_at, now()) + interval '5 minutes'
  END;

  IF v_had_report THEN
    UPDATE public.order_unreachable_reports
       SET report_kind = v_kind,
           reported_at = now(),
           report_lat = p_lat,
           report_lng = p_lng,
           cancel_due_at = v_due
     WHERE id = v_report.id
     RETURNING * INTO v_report;
  ELSE
    INSERT INTO public.order_unreachable_reports (
      restaurant_id, order_id, rider_id, batch_id, batch_index,
      report_kind, status, reported_at, report_lat, report_lng, cancel_due_at
    ) VALUES (
      p_restaurant_id, p_order_id, p_rider_id, v_order.batch_id, v_order.batch_index,
      v_kind, 'open', now(), p_lat, p_lng, v_due
    )
    RETURNING * INTO v_report;
  END IF;

  RETURN QUERY SELECT 'ok'::TEXT, v_report.id, v_report.report_kind,
                      v_report.first_call_at, v_report.reported_at, v_report.cancel_due_at;
END;
$$;

ALTER FUNCTION public.open_unreachable_report(UUID, UUID, UUID, TEXT, DOUBLE PRECISION, DOUBLE PRECISION)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.open_unreachable_report(UUID, UUID, UUID, TEXT, DOUBLE PRECISION, DOUBLE PRECISION)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.open_unreachable_report(UUID, UUID, UUID, TEXT, DOUBLE PRECISION, DOUBLE PRECISION)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 9. Customer reached. Resolves an open report without money movement. A call
--    tap that never became a report may also be closed this way.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_customer_reached(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_actor TEXT
) RETURNS TABLE (status TEXT, report_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_report RECORD;
  v_actor TEXT;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'mark_customer_reached: p_restaurant_id is required';
  END IF;

  SELECT o.rider_id, o.order_status
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_order.order_status IS DISTINCT FROM 'out_for_delivery'
     OR (p_rider_id IS NOT NULL AND v_order.rider_id IS DISTINCT FROM p_rider_id) THEN
    RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  IF p_rider_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.rider_memberships m
     WHERE m.rider_id = p_rider_id
       AND m.restaurant_id = p_restaurant_id
       AND m.status = 'active'
  ) THEN
    RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  SELECT * INTO v_report
    FROM public.order_unreachable_reports r
   WHERE r.order_id = p_order_id
     AND r.restaurant_id = p_restaurant_id
     AND r.status = 'open'
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_report'::TEXT, NULL::UUID;
    RETURN;
  END IF;

  v_actor := NULLIF(btrim(COALESCE(p_actor, '')), '');
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'actor_required'::TEXT, v_report.id;
    RETURN;
  END IF;

  UPDATE public.order_unreachable_reports
     SET status = 'reached',
         resolved_at = now(),
         resolved_by = v_actor,
         resolution_note = COALESCE(resolution_note, 'customer_reached')
   WHERE id = v_report.id;

  RETURN QUERY SELECT 'ok'::TEXT, v_report.id;
END;
$$;

ALTER FUNCTION public.mark_customer_reached(UUID, UUID, UUID, TEXT)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.mark_customer_reached(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_customer_reached(UUID, UUID, UUID, TEXT)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 10. Batch retry. After stop 2 is delivered the rider re-calls stop 1 and
--     either marks them reached or finalizes the unreachable (the caller then
--     invokes resolve_customer_unreachable with the recorded retry).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_unreachable_retry(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_reached BOOLEAN,
  p_lat DOUBLE PRECISION,
  p_lng DOUBLE PRECISION,
  p_actor TEXT
) RETURNS TABLE (
  status TEXT,
  report_id UUID,
  retry_call_at TIMESTAMPTZ,
  cancel_due_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_report RECORD;
  v_stop2_status TEXT;
  v_actor TEXT;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'record_unreachable_retry: p_restaurant_id is required';
  END IF;

  SELECT o.rider_id, o.order_status, o.batch_id, o.batch_index
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_order.rider_id IS DISTINCT FROM p_rider_id
     OR v_order.order_status IS DISTINCT FROM 'out_for_delivery'
     OR COALESCE(v_order.batch_index, 0) <> 1
     OR NOT EXISTS (
       SELECT 1 FROM public.rider_memberships m
        WHERE m.rider_id = p_rider_id
          AND m.restaurant_id = p_restaurant_id
          AND m.status = 'active'
     ) THEN
    RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  SELECT o.order_status INTO v_stop2_status
    FROM public.orders o
   WHERE o.batch_id = v_order.batch_id
     AND o.restaurant_id = p_restaurant_id
     AND o.batch_index = 2
   LIMIT 1;

  IF v_stop2_status IS DISTINCT FROM 'delivered' THEN
    RETURN QUERY SELECT 'stop2_not_delivered'::TEXT, NULL::UUID, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  SELECT * INTO v_report
    FROM public.order_unreachable_reports r
   WHERE r.order_id = p_order_id
     AND r.restaurant_id = p_restaurant_id
     AND r.status = 'open'
     AND r.reported_at IS NOT NULL
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'no_report'::TEXT, NULL::UUID, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_actor := NULLIF(btrim(COALESCE(p_actor, '')), '');

  IF p_reached THEN
    UPDATE public.order_unreachable_reports
       SET retry_call_at = COALESCE(retry_call_at, now()),
           retry_call_lat = COALESCE(retry_call_lat, p_lat),
           retry_call_lng = COALESCE(retry_call_lng, p_lng),
           status = 'reached',
           resolved_at = now(),
           resolved_by = COALESCE(v_actor, 'rider'),
           resolution_note = 'customer_reached_on_retry'
     WHERE id = v_report.id;

    RETURN QUERY SELECT 'reached'::TEXT, v_report.id,
                        (SELECT r.retry_call_at FROM public.order_unreachable_reports r WHERE r.id = v_report.id),
                        NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  UPDATE public.order_unreachable_reports
     SET retry_call_at = COALESCE(retry_call_at, now()),
         retry_call_lat = COALESCE(retry_call_lat, p_lat),
         retry_call_lng = COALESCE(retry_call_lng, p_lng)
   WHERE id = v_report.id;

  RETURN QUERY SELECT 'unreachable'::TEXT, v_report.id,
                      (SELECT r.retry_call_at FROM public.order_unreachable_reports r WHERE r.id = v_report.id),
                      now();
END;
$$;

ALTER FUNCTION public.record_unreachable_retry(UUID, UUID, UUID, BOOLEAN, DOUBLE PRECISION, DOUBLE PRECISION, TEXT)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.record_unreachable_retry(UUID, UUID, UUID, BOOLEAN, DOUBLE PRECISION, DOUBLE PRECISION, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_unreachable_retry(UUID, UUID, UUID, BOOLEAN, DOUBLE PRECISION, DOUBLE PRECISION, TEXT)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 11. Atomic customer-unreachable cancellation. One transaction applies the
--     order transition, the stage-3 money fields, the rider pay, the return
--     obligation (with its clock), the report resolution, and the COD
--     prepaid-only flag. Status-guarded, so a racing customer/owner cancel or
--     sweep resolves exactly once.
--
--     p_clock_started_at NULL means "wait for the batch survivor"; the clock is
--     stamped when stop 2 is delivered.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_customer_unreachable(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_actor TEXT,
  p_resolution TEXT,
  p_report_kind TEXT,
  p_note TEXT,
  p_refund_amount NUMERIC,
  p_cancellation_fee NUMERIC,
  p_clock_started_at TIMESTAMPTZ,
  p_set_prepaid_only BOOLEAN,
  p_require_report BOOLEAN
) RETURNS TABLE (
  outcome TEXT,
  report_id UUID,
  return_id UUID,
  refund_amount NUMERIC,
  rider_earning NUMERIC,
  payment_method TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_report RECORD;
  v_resolution TEXT;
  v_kind TEXT;
  v_actor TEXT;
  v_note TEXT;
  v_is_cod BOOLEAN;
  v_refund NUMERIC;
  v_fee NUMERIC;
  v_earning NUMERIC;
  v_return_id UUID;
  v_report_id UUID;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'resolve_customer_unreachable: p_restaurant_id is required';
  END IF;

  v_resolution := lower(btrim(COALESCE(p_resolution, '')));
  IF v_resolution NOT IN ('cancelled', 'owner_resolved') THEN
    RETURN QUERY SELECT 'invalid_resolution'::TEXT, NULL::UUID, NULL::UUID,
                        NULL::NUMERIC, NULL::NUMERIC, NULL::TEXT;
    RETURN;
  END IF;

  v_kind := lower(btrim(COALESCE(p_report_kind, 'unreachable')));
  IF v_kind NOT IN ('unreachable', 'refused') THEN
    v_kind := 'unreachable';
  END IF;

  v_actor := NULLIF(btrim(COALESCE(p_actor, '')), '');
  IF v_actor IS NULL THEN
    RETURN QUERY SELECT 'actor_required'::TEXT, NULL::UUID, NULL::UUID,
                        NULL::NUMERIC, NULL::NUMERIC, NULL::TEXT;
    RETURN;
  END IF;

  v_note := NULLIF(btrim(COALESCE(p_note, '')), '');

  SELECT o.rider_id,
         o.order_status,
         o.payment_method,
         o.payment_status,
         o.razorpay_payment_id,
         o.delivery_fee,
         o.rider_earning,
         o.batch_id,
         o.customer_phone,
         o.customer_name,
         o.delivery_address
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, NULL::UUID,
                        NULL::NUMERIC, NULL::NUMERIC, NULL::TEXT;
    RETURN;
  END IF;

  IF v_order.order_status IS DISTINCT FROM 'out_for_delivery' THEN
    RETURN QUERY SELECT 'stale'::TEXT, NULL::UUID, NULL::UUID,
                        NULL::NUMERIC, NULL::NUMERIC, v_order.payment_method;
    RETURN;
  END IF;

  IF p_rider_id IS NOT NULL
     AND (v_order.rider_id IS DISTINCT FROM p_rider_id
          OR NOT EXISTS (
            SELECT 1 FROM public.rider_memberships m
             WHERE m.rider_id = p_rider_id
               AND m.restaurant_id = p_restaurant_id
               AND m.status = 'active'
          )) THEN
    RETURN QUERY SELECT 'not_found'::TEXT, NULL::UUID, NULL::UUID,
                        NULL::NUMERIC, NULL::NUMERIC, v_order.payment_method;
    RETURN;
  END IF;

  IF p_require_report THEN
    SELECT * INTO v_report
      FROM public.order_unreachable_reports r
     WHERE r.order_id = p_order_id
       AND r.restaurant_id = p_restaurant_id
       AND r.status = 'open'
     FOR UPDATE;

    IF NOT FOUND OR v_report.reported_at IS NULL THEN
      RETURN QUERY SELECT 'no_report'::TEXT, NULL::UUID, NULL::UUID,
                          NULL::NUMERIC, NULL::NUMERIC, v_order.payment_method;
      RETURN;
    END IF;
    v_report_id := v_report.id;
    v_kind := v_report.report_kind;
  ELSE
    -- Owner manual resolution can close a call-only report or create one.
    SELECT * INTO v_report
      FROM public.order_unreachable_reports r
     WHERE r.order_id = p_order_id
       AND r.restaurant_id = p_restaurant_id
       AND r.status = 'open'
     FOR UPDATE;
    IF FOUND THEN
      v_report_id := v_report.id;
      v_kind := v_report.report_kind;
    END IF;
  END IF;

  v_is_cod := v_order.payment_method = 'cod';
  v_refund := CASE WHEN v_is_cod THEN 0 ELSE GREATEST(0, COALESCE(p_refund_amount, 0)) END;
  v_fee := CASE WHEN v_is_cod THEN 0 ELSE GREATEST(0, COALESCE(p_cancellation_fee, 0)) END;

  v_earning := CASE
    WHEN v_order.delivery_fee IS NOT NULL AND v_order.delivery_fee > 0 THEN v_order.delivery_fee
    WHEN v_order.rider_earning IS NOT NULL AND v_order.rider_earning > 0 THEN v_order.rider_earning
    ELSE 0
  END;

  UPDATE public.orders
     SET order_status = 'cancelled',
         cancelled_by = 'customer_unreachable',
         cancel_reason = COALESCE(
           v_note,
           CASE WHEN v_kind = 'refused' THEN 'customer_refused' ELSE 'customer_unreachable' END
         ),
         delivered_at = NULL,
         cancellation_stage = 3,
         cancellation_fee_amount = v_fee,
         cancellation_refund_amount = v_refund,
         rider_earning = CASE WHEN v_earning > 0 THEN v_earning ELSE public.orders.rider_earning END,
         payment_status = CASE
           WHEN v_is_cod THEN payment_status
           WHEN v_refund > 0 AND (
             payment_status IN ('paid', 'requires_refund')
             OR (payment_status = 'pending' AND razorpay_payment_id IS NOT NULL)
           ) THEN 'requires_refund'
           ELSE payment_status
         END
   WHERE id = p_order_id
     AND restaurant_id = p_restaurant_id
     AND order_status = 'out_for_delivery';

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'stale'::TEXT, NULL::UUID, NULL::UUID,
                        NULL::NUMERIC, NULL::NUMERIC, v_order.payment_method;
    RETURN;
  END IF;

  -- Return obligation. rider_id is NOT NULL on order_returns and stage 3
  -- always has a rider; a legacy rider-less row simply gets no return.
  IF v_order.rider_id IS NOT NULL THEN
    INSERT INTO public.order_returns (
      order_id, rider_id, batch_id, status, return_leg_earning,
      restaurant_id, clock_started_at
    ) VALUES (
      p_order_id, v_order.rider_id, v_order.batch_id, 'pending', 0,
      p_restaurant_id, p_clock_started_at
    )
    ON CONFLICT (order_id) DO NOTHING
    RETURNING id INTO v_return_id;

    IF v_return_id IS NULL THEN
      SELECT r.id INTO v_return_id
        FROM public.order_returns r
       WHERE r.order_id = p_order_id
         AND r.restaurant_id = p_restaurant_id
       LIMIT 1;
    END IF;
  END IF;

  IF v_report_id IS NOT NULL THEN
    UPDATE public.order_unreachable_reports
       SET status = v_resolution,
           resolved_at = now(),
           resolved_by = v_actor,
           resolution_note = COALESCE(v_note,
             CASE WHEN v_kind = 'refused' THEN 'customer_refused' ELSE 'customer_unreachable' END)
     WHERE id = v_report_id;
  ELSIF NOT p_require_report THEN
    -- Owner manual resolution when the rider's GPS could not create a report.
    INSERT INTO public.order_unreachable_reports (
      restaurant_id, order_id, rider_id, batch_id, batch_index,
      report_kind, status, reported_at, resolved_at, resolved_by, resolution_note
    ) VALUES (
      p_restaurant_id, p_order_id,
      COALESCE(v_order.rider_id, p_rider_id),
      v_order.batch_id, NULL,
      v_kind, v_resolution, now(), now(), v_actor,
      COALESCE(v_note,
        CASE WHEN v_kind = 'refused' THEN 'customer_refused' ELSE 'customer_unreachable' END)
    )
    RETURNING id INTO v_report_id;
  END IF;

  IF p_set_prepaid_only AND v_order.customer_phone IS NOT NULL THEN
    INSERT INTO public.customers (
      restaurant_id, phone, name, address, total_orders,
      prepaid_only, prepaid_only_at, prepaid_only_order_id, updated_at
    ) VALUES (
      p_restaurant_id, v_order.customer_phone, v_order.customer_name,
      v_order.delivery_address, 0, true, now(), p_order_id, now()
    )
    ON CONFLICT (restaurant_id, phone) DO UPDATE
    SET prepaid_only = true,
        prepaid_only_at = now(),
        prepaid_only_order_id = p_order_id,
        updated_at = now();
  END IF;

  RETURN QUERY SELECT 'cancelled'::TEXT, v_report_id, v_return_id,
                      v_refund, v_earning, v_order.payment_method;
END;
$$;

ALTER FUNCTION public.resolve_customer_unreachable(
  UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, TIMESTAMPTZ, BOOLEAN, BOOLEAN
) SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.resolve_customer_unreachable(
  UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, TIMESTAMPTZ, BOOLEAN, BOOLEAN
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_customer_unreachable(
  UUID, UUID, UUID, TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, TIMESTAMPTZ, BOOLEAN, BOOLEAN
) TO service_role;

-- ---------------------------------------------------------------------------
-- 12. Leave-at-door delivery. Prepaid only, fresh fix supplied by the caller,
--     keeps the pickup-proof, pay-once, and batch stop-order guards. It skips
--     the customer delivery code because the food is already paid for.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.deliver_order_leave_at_door(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_lat DOUBLE PRECISION,
  p_lng DOUBLE PRECISION
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_first_stop_status TEXT;
  v_earning NUMERIC;
  v_allowed BOOLEAN;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'deliver_order_leave_at_door: p_restaurant_id is required';
  END IF;

  SELECT o.rider_id,
         o.order_status,
         o.pickup_otp_verified_at,
         o.delivery_fee,
         o.rider_earning,
         o.batch_id,
         o.batch_index,
         o.payment_method
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_order.rider_id IS DISTINCT FROM p_rider_id
     OR v_order.order_status IS DISTINCT FROM 'out_for_delivery'
     OR v_order.pickup_otp_verified_at IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.rider_memberships m
        WHERE m.rider_id = p_rider_id
          AND m.restaurant_id = p_restaurant_id
          AND m.status = 'active'
     ) THEN
    RAISE EXCEPTION 'Order not found or delivery proof missing';
  END IF;

  IF v_order.payment_method = 'cod' THEN
    RAISE EXCEPTION 'Leave at door is prepaid only';
  END IF;

  IF v_order.batch_id IS NOT NULL AND COALESCE(v_order.batch_index, 0) > 1 THEN
    SELECT o.order_status INTO v_first_stop_status
      FROM public.orders o
     WHERE o.batch_id = v_order.batch_id
       AND o.restaurant_id = p_restaurant_id
       AND o.batch_index = 1
     LIMIT 1;

    IF v_first_stop_status IS DISTINCT FROM 'delivered'
       AND NOT EXISTS (
         SELECT 1
           FROM public.order_unreachable_reports r
           JOIN public.orders f ON f.id = r.order_id
          WHERE r.restaurant_id = p_restaurant_id
            AND r.status = 'open'
            AND r.reported_at IS NOT NULL
            AND f.batch_id = v_order.batch_id
            AND f.batch_index = 1
       ) THEN
      RAISE EXCEPTION 'Batch: deliver stop 1 first';
    END IF;
  END IF;

  SELECT
    EXISTS (
      SELECT 1 FROM public.restaurant_settings_v2 s
       WHERE s.restaurant_id = p_restaurant_id
         AND s.leave_at_door_enabled = true
    )
    OR EXISTS (
      SELECT 1 FROM public.order_unreachable_reports r
       WHERE r.order_id = p_order_id
         AND r.restaurant_id = p_restaurant_id
         AND r.status = 'open'
         AND r.reported_at IS NOT NULL
         AND r.leave_at_door_authorized_at IS NOT NULL
    )
    INTO v_allowed;

  IF NOT v_allowed THEN
    RAISE EXCEPTION 'Leave at door is not available';
  END IF;

  v_earning := CASE
    WHEN v_order.delivery_fee IS NOT NULL AND v_order.delivery_fee > 0 THEN v_order.delivery_fee
    WHEN v_order.rider_earning IS NOT NULL AND v_order.rider_earning > 0 THEN v_order.rider_earning
    ELSE NULL
  END;

  IF v_earning IS NULL OR v_earning <= 0 THEN
    RAISE EXCEPTION 'Delivery pay unavailable';
  END IF;

  UPDATE public.orders
     SET order_status = 'delivered',
         delivered_at = now(),
         rider_earning = v_earning,
         leave_at_door_at = now(),
         leave_at_door_lat = p_lat,
         leave_at_door_lng = p_lng
   WHERE id = p_order_id
     AND restaurant_id = p_restaurant_id
     AND rider_id = p_rider_id
     AND order_status = 'out_for_delivery';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found or delivery proof missing';
  END IF;

  UPDATE public.order_unreachable_reports
     SET status = 'leave_at_door',
         resolved_at = now(),
         resolved_by = 'rider',
         resolution_note = COALESCE(resolution_note, 'leave_at_door')
   WHERE order_id = p_order_id
     AND restaurant_id = p_restaurant_id
     AND status = 'open';

  UPDATE public.riders
     SET total_deliveries = total_deliveries + 1,
         total_earnings = total_earnings + v_earning
   WHERE id = p_rider_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rider not found';
  END IF;

  -- A delivered stop 2 starts the deferred return clock for an unreachable
  -- stop 1 in the same batch.
  IF v_order.batch_id IS NOT NULL AND COALESCE(v_order.batch_index, 0) > 1 THEN
    UPDATE public.order_returns r
       SET clock_started_at = now()
      FROM public.orders o
     WHERE o.batch_id = v_order.batch_id
       AND o.restaurant_id = p_restaurant_id
       AND o.batch_index = 1
       AND o.order_status = 'cancelled'
       AND r.order_id = o.id
       AND r.restaurant_id = p_restaurant_id
       AND r.status = 'pending'
       AND r.clock_started_at IS NULL;
  END IF;
END;
$$;

ALTER FUNCTION public.deliver_order_leave_at_door(UUID, UUID, UUID, DOUBLE PRECISION, DOUBLE PRECISION)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.deliver_order_leave_at_door(UUID, UUID, UUID, DOUBLE PRECISION, DOUBLE PRECISION)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deliver_order_leave_at_door(UUID, UUID, UUID, DOUBLE PRECISION, DOUBLE PRECISION)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 13. Replace deliver_order with the narrow batch exception and the deferred
--     return clock. Nothing else changes.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.deliver_order(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_override_reason TEXT DEFAULT NULL,
  p_override_by TEXT DEFAULT NULL
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_reason TEXT;
  v_actor TEXT;
  v_has_valid_override BOOLEAN;
  v_first_stop_status TEXT;
  v_earning NUMERIC;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'deliver_order: p_restaurant_id is required';
  END IF;

  SELECT o.rider_id,
         o.order_status,
         o.pickup_otp_verified_at,
         o.delivery_code_required,
         o.delivery_code_verified_at,
         o.delivery_fee,
         o.rider_earning,
         o.batch_id,
         o.batch_index
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_order.rider_id IS DISTINCT FROM p_rider_id
     OR v_order.order_status IS DISTINCT FROM 'out_for_delivery'
     OR v_order.pickup_otp_verified_at IS NULL
     OR NOT EXISTS (
       SELECT 1
         FROM public.rider_memberships m
        WHERE m.rider_id = p_rider_id
          AND m.restaurant_id = p_restaurant_id
          AND m.status = 'active'
     ) THEN
    RAISE EXCEPTION 'Order not found or delivery proof missing';
  END IF;

  -- Batch stop order: stop 2 may be delivered when stop 1 is delivered OR when
  -- stop 1 has an open customer-unreachable report for the same batch. That is
  -- the only exception; any other early stop-2 delivery is refused.
  IF v_order.batch_id IS NOT NULL AND COALESCE(v_order.batch_index, 0) > 1 THEN
    SELECT o.order_status
      INTO v_first_stop_status
      FROM public.orders o
     WHERE o.batch_id = v_order.batch_id
       AND o.restaurant_id = p_restaurant_id
       AND o.batch_index = 1
     LIMIT 1;

    IF v_first_stop_status IS DISTINCT FROM 'delivered'
       AND NOT EXISTS (
         SELECT 1
           FROM public.order_unreachable_reports r
           JOIN public.orders f ON f.id = r.order_id
          WHERE r.restaurant_id = p_restaurant_id
            AND r.status = 'open'
            AND r.reported_at IS NOT NULL
            AND f.batch_id = v_order.batch_id
            AND f.batch_index = 1
       ) THEN
      RAISE EXCEPTION 'Batch: deliver stop 1 first';
    END IF;
  END IF;

  v_reason := NULLIF(btrim(COALESCE(p_override_reason, '')), '');
  v_actor := NULLIF(btrim(COALESCE(p_override_by, '')), '');
  v_has_valid_override := v_reason IS NOT NULL AND char_length(v_reason) >= 3;

  IF v_has_valid_override AND v_actor IS NULL THEN
    RAISE EXCEPTION 'Override actor required';
  END IF;

  IF v_order.delivery_code_required AND v_order.delivery_code_verified_at IS NULL THEN
    IF NOT v_has_valid_override THEN
      RAISE EXCEPTION 'Delivery code required';
    END IF;
  END IF;

  v_earning := CASE
    WHEN v_order.delivery_fee IS NOT NULL AND v_order.delivery_fee > 0
      THEN v_order.delivery_fee
    WHEN v_order.rider_earning IS NOT NULL AND v_order.rider_earning > 0
      THEN v_order.rider_earning
    ELSE NULL
  END;

  IF v_earning IS NULL OR v_earning <= 0 THEN
    RAISE EXCEPTION 'Delivery pay unavailable';
  END IF;

  UPDATE public.orders
     SET order_status = 'delivered',
         delivered_at = NOW(),
         rider_earning = v_earning,
         payment_status = CASE
           WHEN payment_method = 'cod' AND payment_status IN ('pending', 'failed') THEN 'paid'
           ELSE payment_status
         END,
         delivery_override_at = CASE
           WHEN v_has_valid_override THEN COALESCE(delivery_override_at, NOW())
           ELSE delivery_override_at
         END,
         delivery_override_reason = CASE
           WHEN v_has_valid_override THEN v_reason
           ELSE delivery_override_reason
         END,
         delivery_override_by = CASE
           WHEN v_has_valid_override THEN v_actor
           ELSE delivery_override_by
         END
   WHERE id = p_order_id
     AND restaurant_id = p_restaurant_id
     AND rider_id = p_rider_id
     AND order_status = 'out_for_delivery'
     AND pickup_otp_verified_at IS NOT NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found or delivery proof missing';
  END IF;

  UPDATE public.riders
     SET total_deliveries = total_deliveries + 1,
         total_earnings = total_earnings + v_earning
   WHERE id = p_rider_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rider not found';
  END IF;

  -- A delivered stop 2 starts the deferred return clock for an unreachable
  -- stop 1 in the same batch.
  IF v_order.batch_id IS NOT NULL AND COALESCE(v_order.batch_index, 0) > 1 THEN
    UPDATE public.order_returns r
       SET clock_started_at = now()
      FROM public.orders o
     WHERE o.batch_id = v_order.batch_id
       AND o.restaurant_id = p_restaurant_id
       AND o.batch_index = 1
       AND o.order_status = 'cancelled'
       AND r.order_id = o.id
       AND r.restaurant_id = p_restaurant_id
       AND r.status = 'pending'
       AND r.clock_started_at IS NULL;
  END IF;
END;
$$;

ALTER FUNCTION public.deliver_order(UUID, UUID, UUID, TEXT, TEXT)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.deliver_order(UUID, UUID, NUMERIC)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.deliver_order(UUID, UUID, NUMERIC, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.deliver_order(UUID, UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deliver_order(UUID, UUID, UUID, TEXT, TEXT)
  TO service_role;
