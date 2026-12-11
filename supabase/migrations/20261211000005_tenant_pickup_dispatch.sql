-- S2-04: tenant-aware pickup verification and dispatch.
--
-- Dispatch is tenant-aware: every RPC takes the server-resolved tenant, the
-- order row must belong to that tenant, and the rider must hold an ACTIVE
-- membership at that tenant. A rider from tenant A can no longer verify the
-- pickup code or dispatch tenant B's order by guessing its id.
--
-- The pickup code hash is compared inside the same transaction that moves the
-- order to out_for_delivery and closes the code, so a direct service-role call
-- cannot dispatch without the entered code.
--
-- Additive and restaurant-neutral: no table/column drops, no data rewrite. The
-- previous two-argument overloads keep existing rows callable by the owner but
-- are revoked so no caller can bypass the tenant assertion.

-- ---------------------------------------------------------------------------
-- 1. Manual-dispatch audit actor. `manual_dispatch` stays the marker and
--    `manual_dispatch_note` stays the human-readable note; this column records
--    who asserted the handover.
-- ---------------------------------------------------------------------------
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS manual_dispatch_by TEXT;

COMMENT ON COLUMN public.orders.manual_dispatch_by IS
  'Audit actor for a manual dispatch fallback (owner path stamps "owner")';

-- ---------------------------------------------------------------------------
-- 2. Pickup-code failure counter is tenant-aware. A caller can only bump the
--    attempts of an order owned by the supplied tenant.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_pickup_code_failure(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_max_attempts INTEGER,
  p_lockout_seconds INTEGER
) RETURNS TABLE (attempts INTEGER, locked_until TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_attempts INTEGER;
  v_locked_until TIMESTAMPTZ;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'record_pickup_code_failure: p_restaurant_id is required';
  END IF;

  UPDATE public.order_pickup_codes c
     SET attempts = CASE
           WHEN c.locked_until IS NOT NULL AND c.locked_until <= now() THEN 1
           ELSE c.attempts + 1
         END,
         locked_until = CASE
           WHEN (CASE
                   WHEN c.locked_until IS NOT NULL AND c.locked_until <= now() THEN 1
                   ELSE c.attempts + 1
                 END) >= p_max_attempts
           THEN now() + make_interval(secs => p_lockout_seconds)
           ELSE NULL
         END
   WHERE c.order_id = p_order_id
     AND c.closed_at IS NULL
     AND EXISTS (
       SELECT 1
         FROM public.orders o
        WHERE o.id = c.order_id
          AND o.restaurant_id = p_restaurant_id
     )
  RETURNING c.attempts, c.locked_until
  INTO v_attempts, v_locked_until;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  RETURN QUERY SELECT v_attempts, v_locked_until;
END;
$$;

REVOKE ALL ON FUNCTION public.record_pickup_code_failure(UUID, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_pickup_code_failure(UUID, UUID, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_pickup_code_failure(UUID, UUID, INTEGER, INTEGER)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Rider pickup verification. Tenant + active membership + order/rider
--    ownership + code hash + ready status are all asserted before the atomic
--    dispatch. A retry of an already-dispatched order reports success without
--    a second transition.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.verify_pickup_code(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_code_hash TEXT
) RETURNS TABLE (order_id UUID, dispatched BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_batch_id UUID;
  v_status TEXT;
  v_stop_ids UUID[];
  v_batch_count INTEGER;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'verify_pickup_code: p_restaurant_id is required';
  END IF;

  IF p_order_id IS NULL OR p_rider_id IS NULL OR p_code_hash IS NULL OR p_code_hash = '' THEN
    RETURN QUERY SELECT p_order_id, false;
    RETURN;
  END IF;

  -- The rider must be active at the supplied tenant. A stale or forged rider
  -- id from another tenant can never verify this tenant's pickup code.
  IF NOT EXISTS (
    SELECT 1
      FROM public.rider_memberships m
     WHERE m.rider_id = p_rider_id
       AND m.restaurant_id = p_restaurant_id
       AND m.status = 'active'
  ) THEN
    RETURN QUERY SELECT p_order_id, false;
    RETURN;
  END IF;

  SELECT o.batch_id, o.order_status
    INTO v_batch_id, v_status
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.rider_id = p_rider_id
     AND o.restaurant_id = p_restaurant_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT p_order_id, false;
    RETURN;
  END IF;

  IF v_status IS NULL OR v_status NOT IN ('ready', 'out_for_delivery') THEN
    RETURN QUERY SELECT p_order_id, false;
    RETURN;
  END IF;

  IF v_batch_id IS NULL THEN
    v_stop_ids := ARRAY[p_order_id];
  ELSE
    SELECT array_agg(o.id ORDER BY o.id)
      INTO v_stop_ids
      FROM public.orders o
     WHERE o.batch_id = v_batch_id
       AND o.rider_id = p_rider_id
       AND o.restaurant_id = p_restaurant_id
       AND o.order_status IN ('ready', 'out_for_delivery');

    SELECT count(*)
      INTO v_batch_count
      FROM public.orders o
     WHERE o.batch_id = v_batch_id
       AND o.rider_id = p_rider_id
       AND o.restaurant_id = p_restaurant_id;

    -- All-or-nothing: one non-ready (or cross-tenant) stop fails the batch.
    IF v_stop_ids IS NULL OR array_length(v_stop_ids, 1) <> v_batch_count THEN
      RETURN QUERY SELECT p_order_id, false;
      RETURN;
    END IF;
  END IF;

  -- The action computed this hash from the rider-entered code. Comparing it
  -- here keeps verification and the state transition in one transaction and
  -- refuses a direct call that does not know the code.
  IF v_status = 'ready' THEN
    IF NOT EXISTS (
      SELECT 1
        FROM public.order_pickup_codes c
       WHERE c.order_id = p_order_id
         AND c.code_hash = p_code_hash
         AND c.closed_at IS NULL
         AND (c.locked_until IS NULL OR c.locked_until <= now())
    ) THEN
      RETURN QUERY SELECT p_order_id, false;
      RETURN;
    END IF;

    -- The rest of the batch must not be closed or locked either.
    IF EXISTS (
      SELECT 1
        FROM public.order_pickup_codes c
       WHERE c.order_id = ANY(v_stop_ids)
         AND (
           c.closed_at IS NOT NULL
           OR (c.locked_until IS NOT NULL AND c.locked_until > now())
         )
    ) THEN
      RETURN QUERY SELECT p_order_id, false;
      RETURN;
    END IF;
  END IF;

  -- Deterministic lock order: two riders verifying sibling stops cannot deadlock.
  PERFORM 1
    FROM public.orders o
   WHERE o.id = ANY(v_stop_ids)
   ORDER BY o.id
   FOR UPDATE;

  -- Already dispatched: report the current batch state without writing again.
  IF NOT EXISTS (
    SELECT 1 FROM public.orders o
     WHERE o.id = ANY(v_stop_ids) AND o.order_status = 'ready'
  ) THEN
    RETURN QUERY
      SELECT o.id, (o.order_status = 'out_for_delivery')
        FROM public.orders o
       WHERE o.id = ANY(v_stop_ids);
    RETURN;
  END IF;

  RETURN QUERY
  WITH upd AS (
    UPDATE public.orders o
       SET order_status = 'out_for_delivery',
           pickup_otp_verified_at = now(),
           rider_started_at = COALESCE(o.rider_started_at, now()),
           manual_dispatch = false,
           manual_dispatch_note = 'Rider verified pickup code'
     WHERE o.id = ANY(v_stop_ids)
       AND o.restaurant_id = p_restaurant_id
       AND o.order_status = 'ready'
    RETURNING o.id
  ), closed AS (
    UPDATE public.order_pickup_codes c
       SET closed_at = now(),
           closed_reason = 'dispatched',
           closed_by = 'rider'
     WHERE c.order_id IN (SELECT id FROM upd)
       AND c.closed_at IS NULL
    RETURNING c.order_id
  )
  SELECT p.id,
         EXISTS (SELECT 1 FROM upd u WHERE u.id = p.id)
         OR EXISTS (
           SELECT 1 FROM public.orders o
            WHERE o.id = p.id AND o.order_status = 'out_for_delivery'
         )
    FROM unnest(v_stop_ids) AS p(id);
END;
$$;

REVOKE ALL ON FUNCTION public.verify_pickup_code(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.verify_pickup_code(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_pickup_code(UUID, UUID, UUID, TEXT)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Owner manual dispatch. Tenant-scoped, audited (marker, note, actor), closes
--    the pickup code, and is idempotent on retry.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.dispatch_pickup_order(
  p_restaurant_id UUID,
  p_order_ids UUID[],
  p_dispatched_by TEXT DEFAULT 'owner'
) RETURNS TABLE (order_id UUID, dispatched BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'dispatch_pickup_order: p_restaurant_id is required';
  END IF;

  RETURN QUERY
  WITH upd AS (
    UPDATE public.orders o
       SET order_status = 'out_for_delivery',
           pickup_otp_verified_at = now(),
           rider_started_at = CASE WHEN o.rider_id IS NOT NULL
                                   THEN COALESCE(o.rider_started_at, now())
                                   ELSE o.rider_started_at END,
           manual_dispatch = true,
           manual_dispatch_by = p_dispatched_by,
           manual_dispatch_note = 'Owner dispatch: visual pickup code confirmed'
     WHERE o.id = ANY(p_order_ids)
       AND o.restaurant_id = p_restaurant_id
       AND o.order_status = 'ready'
    RETURNING o.id
  ), closed AS (
    UPDATE public.order_pickup_codes c
       SET closed_at = now(), closed_reason = 'dispatched', closed_by = p_dispatched_by
     WHERE c.order_id IN (SELECT id FROM upd) AND c.closed_at IS NULL
    RETURNING c.order_id
  )
  SELECT p.id,
         EXISTS (SELECT 1 FROM upd u WHERE u.id = p.id)
         OR EXISTS (
           SELECT 1 FROM public.orders o
            WHERE o.id = p.id
              AND o.restaurant_id = p_restaurant_id
              AND o.order_status = 'out_for_delivery'
         )
    FROM unnest(p_order_ids) AS p(id);
END;
$$;

REVOKE ALL ON FUNCTION public.dispatch_pickup_order(UUID[], TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.dispatch_pickup_order(UUID, UUID[], TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_pickup_order(UUID, UUID[], TEXT)
  TO service_role;
