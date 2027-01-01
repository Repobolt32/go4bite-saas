-- Ticket #205: switch-aware rider active-order cap.
--
-- Replaces enforce_rider_active_cap so new rider assignments are capped at:
--   * two active orders when the tenant's Automatic batching switch is on
--     (the default, including a missing restaurant_settings_v2 row), or
--   * one active order when it is off.
--
-- The check runs only on assignment transitions: an INSERT that carries a
-- rider_id, or an UPDATE that changes rider_id to a non-null value. Updates
-- that leave rider_id unchanged (all status transitions, grandfathered batched
-- pairs, cancellation/delivery) skip the check entirely, so turning the switch
-- off never cancels or blocks existing batches; it only refuses new
-- assignments.
--
-- Lock order (matches accept_second_order_batch_v2): per-rider advisory
-- transaction lock first, then the tenant's restaurant_settings_v2 row
-- FOR SHARE. A switch-off save either commits before this read (the assignment
-- sees it off and is capped at one) or waits for this transaction (the
-- assignment stands). Missing settings row or null flag is treated as enabled.
-- The cap still counts only the order's own restaurant
-- (`restaurant_id IS NOT DISTINCT FROM NEW.restaurant_id`), so two tenants
-- never share a rider's capacity and another restaurant's orders never consume
-- this tenant's cap.

CREATE OR REPLACE FUNCTION public.enforce_rider_active_cap()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_other_active integer;
  v_batching_enabled boolean;
  v_active_limit integer;
BEGIN
  IF NEW.rider_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.order_status IN ('delivered', 'cancelled') THEN
    RETURN NEW;
  END IF;

  -- Only assignment transitions are capped. Status-only updates (including
  -- grandfathered batched pairs after the switch is turned off) skip the check.
  IF TG_OP = 'UPDATE' THEN
    IF OLD.rider_id IS NOT DISTINCT FROM NEW.rider_id THEN
      RETURN NEW;
    END IF;
  END IF;

  -- Serialize concurrent assignments for the same rider, then share-lock the
  -- tenant's settings row in the same order as second-order acceptance.
  PERFORM pg_advisory_xact_lock(hashtext(NEW.rider_id::text));

  SELECT COALESCE(s.batching_enabled, true)
    INTO v_batching_enabled
    FROM public.restaurant_settings_v2 s
   WHERE s.restaurant_id = NEW.restaurant_id
   FOR SHARE;

  IF NOT FOUND THEN
    v_batching_enabled := true;
  END IF;

  v_active_limit := CASE WHEN v_batching_enabled THEN 2 ELSE 1 END;

  SELECT COUNT(*) INTO v_other_active
  FROM public.orders
  WHERE rider_id = NEW.rider_id
    AND restaurant_id IS NOT DISTINCT FROM NEW.restaurant_id
    AND id <> NEW.id
    AND order_status NOT IN ('delivered', 'cancelled');

  IF v_other_active >= v_active_limit THEN
    IF v_batching_enabled THEN
      RAISE EXCEPTION 'Rider % already has 2 active orders', NEW.rider_id;
    ELSE
      RAISE EXCEPTION 'Rider % already has 1 active order (automatic batching is off)', NEW.rider_id;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;
