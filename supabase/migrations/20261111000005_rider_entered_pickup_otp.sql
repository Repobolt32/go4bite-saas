-- Rider-entered pickup OTP.
-- The owner screen displays the stable code; the rider types it in the app.
-- The action compares the HMAC hash, then this RPC dispatches atomically.

ALTER TABLE public.order_pickup_codes
  ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

-- Increment the wrong-attempt counter and lock the code when the cap is hit.
CREATE OR REPLACE FUNCTION public.record_pickup_code_failure(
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
  RETURNING c.attempts, c.locked_until
  INTO v_attempts, v_locked_until;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  RETURN QUERY SELECT v_attempts, v_locked_until;
END;
$$;

-- Called only after the action has compared the submitted code against
-- order_pickup_codes.code_hash. Dispatches the rider's ready batch atomically.
CREATE OR REPLACE FUNCTION public.verify_pickup_code(
  p_order_id UUID,
  p_rider_id UUID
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
  SELECT o.batch_id, o.order_status
    INTO v_batch_id, v_status
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.rider_id = p_rider_id;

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
       AND o.order_status IN ('ready', 'out_for_delivery');

    SELECT count(*)
      INTO v_batch_count
      FROM public.orders o
     WHERE o.batch_id = v_batch_id
       AND o.rider_id = p_rider_id;

    IF v_stop_ids IS NULL OR array_length(v_stop_ids, 1) <> v_batch_count THEN
      RETURN QUERY SELECT p_order_id, false;
      RETURN;
    END IF;
  END IF;

  -- The action already compared the submitted code to code_hash. The RPC must
  -- still refuse a closed or locked code so a direct service-role call cannot
  -- bypass the attempt cap.
  IF v_status = 'ready' THEN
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

REVOKE ALL ON FUNCTION public.record_pickup_code_failure(UUID, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.verify_pickup_code(UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_pickup_code_failure(UUID, INTEGER, INTEGER)
  TO service_role;
GRANT EXECUTE ON FUNCTION public.verify_pickup_code(UUID, UUID)
  TO service_role;
