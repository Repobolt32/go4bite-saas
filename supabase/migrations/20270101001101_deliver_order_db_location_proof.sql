-- Ticket #214: move delivery location proof authority into deliver_order.
--
-- The rider action already checks a fresh fix at the pin in JS, but the RPC
-- must be the authority using the database clock: unless a valid audited
-- override is supplied, the rider's stored location must be <=60s old and
-- within 200m of the order coordinates (haversine). Signature and all existing
-- batch/pay/code/override semantics are preserved.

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
  v_rider RECORD;
  v_reason TEXT;
  v_actor TEXT;
  v_has_valid_override BOOLEAN;
  v_first_stop_status TEXT;
  v_earning NUMERIC;
  v_rider_lat DOUBLE PRECISION;
  v_rider_lng DOUBLE PRECISION;
  v_distance_km DOUBLE PRECISION;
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
         o.batch_index,
         o.lat,
         o.lng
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

  -- DB-clock arrival proof. An audited owner override bypasses the GPS check;
  -- every rider delivery must have a fresh (<=60s) fix within 200m.
  IF NOT v_has_valid_override THEN
    SELECT r.current_location, r.location_updated_at
      INTO v_rider
      FROM public.riders r
     WHERE r.id = p_rider_id;

    IF NOT FOUND
       OR v_rider.current_location IS NULL
       OR v_rider.location_updated_at IS NULL
       OR v_rider.location_updated_at < now() - interval '60 seconds' THEN
      RAISE EXCEPTION 'Delivery proof missing: rider location unavailable';
    END IF;

    BEGIN
      v_rider_lat := (v_rider.current_location ->> 'lat')::DOUBLE PRECISION;
      v_rider_lng := (v_rider.current_location ->> 'lng')::DOUBLE PRECISION;
    EXCEPTION WHEN OTHERS THEN
      v_rider_lat := NULL;
      v_rider_lng := NULL;
    END;

    IF v_rider_lat IS NULL OR v_rider_lng IS NULL
       OR v_rider_lat < -90 OR v_rider_lat > 90
       OR v_rider_lng < -180 OR v_rider_lng > 180
       OR v_order.lat IS NULL OR v_order.lng IS NULL THEN
      RAISE EXCEPTION 'Delivery proof missing: rider location unavailable';
    END IF;

    v_distance_km := 6371 * 2 * asin(sqrt(
      power(sin(radians((v_rider_lat - v_order.lat) / 2)), 2)
      + cos(radians(v_order.lat)) * cos(radians(v_rider_lat))
        * power(sin(radians((v_rider_lng - v_order.lng) / 2)), 2)
    ));

    IF v_distance_km > 0.2 THEN
      RAISE EXCEPTION 'You are not at the delivery address';
    END IF;
  END IF;

  v_earning := CASE
    WHEN v_order.rider_earning IS NOT NULL AND v_order.rider_earning > 0
      THEN v_order.rider_earning
    WHEN v_order.delivery_fee IS NOT NULL AND v_order.delivery_fee > 0
      THEN v_order.delivery_fee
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
REVOKE ALL ON FUNCTION public.deliver_order(UUID, UUID, UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.deliver_order(UUID, UUID, UUID, TEXT, TEXT)
  TO service_role;
