-- #214: customer-unavailable journey (5 -> 7 minute wait).
--
-- The legacy report opener now anchors the same 7-minute wait as
-- start_customer_unavailable_wait / CUSTOMER_UNAVAILABLE_WAIT_MINUTES.
-- The sweep no longer auto-cancels by time; cancel_due_at is the visible wait
-- deadline only. Signature, grants and search_path pin are unchanged.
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
    ELSE COALESCE(v_report.first_call_at, now()) + interval '7 minutes'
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

