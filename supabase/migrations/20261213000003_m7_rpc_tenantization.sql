-- S4-09: tenantize the remaining M7 singleton RPCs.
--
-- Additive and restaurant-neutral. No table, column, or data change. Only the
-- superseded tenant-less *function overloads* named by the S4 spec §11 are
-- dropped, after their tenant-parameterized replacements exist:
--
--   * enforce_rider_active_cap: the max-2-active-order cap counts only orders
--     of the row's own restaurant, so two tenants no longer compete for one cap.
--   * auto_complete_stuck_orders(p_restaurant_id): a per-tenant sweep.
--   * force_close_stale_returns(p_restaurant_id, p_timeout_minutes): a
--     per-tenant sweep.
--
-- Callers (the complete-stuck-orders cron route and the returns-SLA sweep)
-- enumerate active tenants and pass each tenant's id. The pg_cron job is
-- re-registered with the same name so it loops active tenants too.
--
-- increment_rider_settlement is classified legacy-only (COMMENT below): it has
-- no application caller and riders.total_settled is maintained by the
-- tenant-aware settle_rider_week RPC. It is retired in the M10 cleanup.

-- ---------------------------------------------------------------------------
-- 1. Rider active cap counts only the order's restaurant.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.enforce_rider_active_cap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_other_active integer;
BEGIN
  IF NEW.rider_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.order_status IN ('delivered', 'cancelled') THEN
    RETURN NEW;
  END IF;

  -- Serialize concurrent accepts for the same rider. The lock stays per rider:
  -- a rider is a global identity, so one lock keeps overlapping writes
  -- ordered even if a legacy row has a NULL restaurant_id.
  PERFORM pg_advisory_xact_lock(hashtext(NEW.rider_id::text));

  SELECT COUNT(*) INTO v_other_active
  FROM public.orders
  WHERE rider_id = NEW.rider_id
    AND restaurant_id IS NOT DISTINCT FROM NEW.restaurant_id
    AND id <> NEW.id
    AND order_status NOT IN ('delivered', 'cancelled');

  IF v_other_active >= 2 THEN
    RAISE EXCEPTION 'Rider % already has 2 active orders', NEW.rider_id;
  END IF;

  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Auto-complete is a per-tenant sweep.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auto_complete_stuck_orders(p_restaurant_id UUID)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
  v_cutoff TIMESTAMPTZ := now() - interval '2 hours';
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'auto_complete_stuck_orders: p_restaurant_id is required';
  END IF;

  UPDATE public.orders
     SET order_status = 'delivered',
         delivered_at = now(),
         auto_completed_at = now(),
         payment_status = CASE
           WHEN payment_method = 'cod' AND payment_status IN ('pending', 'failed') THEN 'paid'
           ELSE payment_status
         END,
         updated_at = now()
   WHERE restaurant_id = p_restaurant_id
     AND order_status = 'out_for_delivery'
     AND rapido_booked_at IS NOT NULL
     AND rider_id IS NULL
     AND COALESCE(rider_started_at, updated_at, created_at) < v_cutoff;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_complete_stuck_orders(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_complete_stuck_orders(UUID) TO service_role;

-- The zero-tenant overload must not remain callable.
DROP FUNCTION IF EXISTS public.auto_complete_stuck_orders();

-- ---------------------------------------------------------------------------
-- 3. Stale-return force-close is a per-tenant sweep.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.force_close_stale_returns(
  p_restaurant_id UUID,
  p_timeout_minutes INTEGER DEFAULT 20
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count INTEGER;
  v_reason CONSTANT TEXT := 'System force-close: handback not confirmed within timeout';
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'force_close_stale_returns: p_restaurant_id is required';
  END IF;

  UPDATE public.order_returns
  SET status = 'force_closed',
      force_closed_at = now(),
      confirmed_by = COALESCE(confirmed_by, 'system_force_close'),
      confirmed_at = COALESCE(confirmed_at, now()),
      force_close_reason = COALESCE(force_close_reason, v_reason),
      notes = COALESCE(notes, v_reason)
  WHERE restaurant_id = p_restaurant_id
    AND status = 'pending'
    -- A NULL clock means the return is waiting for a batch survivor; it must
    -- never be force-closed on the cancellation timestamp alone.
    AND clock_started_at IS NOT NULL
    AND clock_started_at < now() - (COALESCE(p_timeout_minutes, 20) || ' minutes')::INTERVAL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.force_close_stale_returns(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.force_close_stale_returns(UUID, INTEGER) TO service_role;

-- The tenant-less overload must not remain callable.
DROP FUNCTION IF EXISTS public.force_close_stale_returns(INTEGER);

-- ---------------------------------------------------------------------------
-- 4. Classify the legacy settlement increment. riders.total_settled is a
--    global identity aggregate, but this RPC predates the tenant-aware
--    settle_rider_week and has no application caller.
-- ---------------------------------------------------------------------------
COMMENT ON FUNCTION public.increment_rider_settlement(UUID, NUMERIC) IS
  'LEGACY-ONLY (S4-09/M7): no application callers; riders.total_settled is maintained by settle_rider_week(p_restaurant_id, ...). Retired in the M10 cleanup.';

-- ---------------------------------------------------------------------------
-- 5. pg_cron 'complete-stuck-orders': re-register under the same name, looping
--    active tenants and passing each tenant's id. The job name is preserved so
--    operators keep their single scheduled entry.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'complete-stuck-orders') THEN
    PERFORM cron.unschedule('complete-stuck-orders');
  END IF;

  PERFORM cron.schedule(
    'complete-stuck-orders',
    '*/15 * * * *',
    $cmd$DO $sweep$ DECLARE r RECORD; BEGIN FOR r IN SELECT id FROM public.restaurants WHERE status = 'active' LOOP PERFORM public.auto_complete_stuck_orders(r.id); END LOOP; END $sweep$;$cmd$
  );
END
$$;
