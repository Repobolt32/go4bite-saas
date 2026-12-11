-- S2-05: tenant-aware delivery and pay-once.
--
-- Delivery completion takes the server-resolved tenant, asserts the rider's
-- active membership at that tenant, and asserts ownership of the order (same
-- tenant, same rider). A rider from tenant A can no longer deliver tenant B's
-- order by guessing its id, and a direct service-role call cannot skip the
-- tenant boundary.
--
-- Pay is the order's stored delivery fee. The caller no longer supplies an
-- earning, so a caller cannot pay more (or less) than the customer was charged
-- for delivery. The delivered transition and the rider aggregate credit stay
-- in one transaction, guarded by the current status, so a retry is inert.
--
-- Additive and restaurant-neutral: new function signatures only, no table or
-- column drops and no data rewrite. The old signatures are revoked so no
-- caller can bypass the tenant and membership assertions.

-- ---------------------------------------------------------------------------
-- 1. Delivery-code verification. Tenant, active membership, order ownership,
--    out_for_delivery, and attempts/lockout are asserted before the code is
--    accepted. A cross-tenant order is "not_available" without writing.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_delivery_code(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_code_hash TEXT
) RETURNS TABLE (
  status TEXT,
  attempts_remaining INTEGER,
  locked_until TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
  v_submitted TEXT;
  v_expected TEXT;
  v_next_attempts INTEGER;
  v_locked_until TIMESTAMPTZ;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'verify_delivery_code: p_restaurant_id is required';
  END IF;

  IF p_order_id IS NULL OR p_rider_id IS NULL THEN
    RETURN QUERY SELECT 'not_available'::TEXT, 0::INTEGER, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  SELECT o.rider_id,
         o.order_status,
         o.delivery_code_required,
         o.delivery_code_hash,
         o.delivery_code_verified_at,
         o.delivery_code_attempts,
         o.delivery_code_locked_until
    INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND
     OR v_order.rider_id IS DISTINCT FROM p_rider_id
     OR v_order.order_status IS DISTINCT FROM 'out_for_delivery'
     OR NOT EXISTS (
       SELECT 1
         FROM public.rider_memberships m
        WHERE m.rider_id = p_rider_id
          AND m.restaurant_id = p_restaurant_id
          AND m.status = 'active'
     ) THEN
    RETURN QUERY SELECT 'not_available'::TEXT, 0::INTEGER, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF NOT v_order.delivery_code_required THEN
    RETURN QUERY SELECT 'not_required'::TEXT, 0::INTEGER, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_order.delivery_code_verified_at IS NOT NULL THEN
    RETURN QUERY SELECT
      'already_verified'::TEXT,
      GREATEST(0, 5 - COALESCE(v_order.delivery_code_attempts, 0))::INTEGER,
      NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_order.delivery_code_locked_until IS NOT NULL
     AND v_order.delivery_code_locked_until > now() THEN
    RETURN QUERY SELECT 'locked'::TEXT, 0::INTEGER, v_order.delivery_code_locked_until;
    RETURN;
  END IF;

  v_submitted := lower(btrim(COALESCE(p_code_hash, '')));
  v_expected := lower(btrim(COALESCE(v_order.delivery_code_hash, '')));

  IF v_submitted <> '' AND v_submitted = v_expected THEN
    UPDATE public.orders
       SET delivery_code_verified_at = now(),
           delivery_code_attempts = 0,
           delivery_code_locked_until = NULL
     WHERE id = p_order_id
       AND restaurant_id = p_restaurant_id;

    RETURN QUERY SELECT 'ok'::TEXT, 0::INTEGER, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  v_next_attempts := CASE
    WHEN v_order.delivery_code_locked_until IS NOT NULL
         AND v_order.delivery_code_locked_until <= now() THEN 1
    ELSE COALESCE(v_order.delivery_code_attempts, 0) + 1
  END;

  IF v_next_attempts >= 5 THEN
    v_locked_until := now() + interval '15 minutes';
    UPDATE public.orders
       SET delivery_code_attempts = v_next_attempts,
           delivery_code_locked_until = v_locked_until
     WHERE id = p_order_id
       AND restaurant_id = p_restaurant_id;

    RETURN QUERY SELECT 'locked'::TEXT, 0::INTEGER, v_locked_until;
    RETURN;
  END IF;

  UPDATE public.orders
     SET delivery_code_attempts = v_next_attempts,
         delivery_code_locked_until = NULL
   WHERE id = p_order_id
     AND restaurant_id = p_restaurant_id;

  RETURN QUERY SELECT 'invalid'::TEXT, (5 - v_next_attempts)::INTEGER, NULL::TIMESTAMPTZ;
END;
$$;

ALTER FUNCTION public.verify_delivery_code(UUID, UUID, UUID, TEXT)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.verify_delivery_code(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.verify_delivery_code(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_delivery_code(UUID, UUID, UUID, TEXT)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Delivery completion. Tenant, active membership, order ownership, status,
--    pickup proof, and batch stop order are asserted before any write. The
--    earning is the order's stored delivery fee (legacy null-fee rows fall
--    back to their stored earning); the caller cannot override it.
--
--    An owner override keeps the existing audited escape hatch: it requires a
--    reason and an actor when the customer code is required but unverified.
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

  -- Batch stop order: stop 2 cannot be handed over before stop 1.
  IF v_order.batch_id IS NOT NULL AND COALESCE(v_order.batch_index, 0) > 1 THEN
    SELECT o.order_status
      INTO v_first_stop_status
      FROM public.orders o
     WHERE o.batch_id = v_order.batch_id
       AND o.restaurant_id = p_restaurant_id
       AND o.batch_index = 1
     LIMIT 1;

    IF v_first_stop_status IS DISTINCT FROM 'delivered' THEN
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

  -- Pay exactly the customer's delivery fee. `create_order_with_items` has
  -- always written 0 (not NULL) when no fee was supplied, so a zero fee is
  -- treated as "not set" and only a legacy positive stored earning is used.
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
