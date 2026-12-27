-- Fix: allow delivering batch stop 2 after stop 1 was cancelled via the
-- customer-unreachable protocol (or any stage-3 cancellation).
--
-- The deferred return clock explicitly waits for stop 2 to be delivered when
-- stop 1 is cancelled first, but the stop-order guard only allowed stop 1
-- 'delivered' or an OPEN unreachable report. An owner resolution closes the
-- report and marks stop 1 cancelled, which left stop 2 undeliverable forever.
--
-- Additive/restaurant-neutral: recreates the two delivery RPCs unchanged except
-- the stop-1 guard now accepts 'cancelled' as well as 'delivered'.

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

  -- Stop 2 may be delivered once stop 1 is delivered or cancelled, or while
  -- stop 1 has an open unreachable report (a cancelled stop 1 has no open report).
  IF v_order.batch_id IS NOT NULL AND COALESCE(v_order.batch_index, 0) > 1 THEN
    SELECT o.order_status INTO v_first_stop_status
      FROM public.orders o
     WHERE o.batch_id = v_order.batch_id
       AND o.restaurant_id = p_restaurant_id
       AND o.batch_index = 1
     LIMIT 1;

    IF v_first_stop_status IS NULL
       OR v_first_stop_status NOT IN ('delivered', 'cancelled')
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

  -- Batch stop order: stop 2 may be delivered when stop 1 is delivered OR
  -- cancelled, OR while stop 1 has an open customer-unreachable report for the
  -- same batch. A resolved owner cancellation closes the report, so cancelled
  -- must be allowed here; any other early stop-2 delivery is refused.
  IF v_order.batch_id IS NOT NULL AND COALESCE(v_order.batch_index, 0) > 1 THEN
    SELECT o.order_status
      INTO v_first_stop_status
      FROM public.orders o
     WHERE o.batch_id = v_order.batch_id
       AND o.restaurant_id = p_restaurant_id
       AND o.batch_index = 1
     LIMIT 1;

    IF v_first_stop_status IS NULL
       OR v_first_stop_status NOT IN ('delivered', 'cancelled')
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
