-- #149 (B2): Weekly settlement component snapshots via 12-arg settle_rider_week.
--
-- Extends tenant-scoped public.settle_rider_week(p_restaurant_id, ...) from 9
-- args to 12 args to accept and persist delivered_base_pay,
-- delivered_return_pay, and delivered_peak_pay alongside existing totals.
-- Legacy rider_settlements rows with NULL component columns are left untouched
-- (no historical backfill).
-- Revokes and drops the replaced 9-arg signature, keeps any legacy 8-arg
-- signature revoked from all roles, and grants EXECUTE on the 12-arg
-- signature to service_role only.

CREATE OR REPLACE FUNCTION public.settle_rider_week(
  p_restaurant_id UUID,
  p_rider_id UUID,
  p_week_start DATE,
  p_week_end DATE,
  p_total_deliveries INTEGER,
  p_total_earnings NUMERIC,
  p_total_bonus NUMERIC,
  p_total_amount NUMERIC,
  p_notes TEXT,
  p_delivered_base_pay NUMERIC DEFAULT 0,
  p_delivered_return_pay NUMERIC DEFAULT 0,
  p_delivered_peak_pay NUMERIC DEFAULT 0
) RETURNS NUMERIC
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_prev NUMERIC := 0;
  v_delta NUMERIC;
  v_base_pay NUMERIC;
  v_return_pay NUMERIC;
  v_peak_pay NUMERIC;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'settle_rider_week: p_restaurant_id is required';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.restaurants r WHERE r.id = p_restaurant_id) THEN
    RAISE EXCEPTION 'settle_rider_week: unknown restaurant';
  END IF;

  -- Serialize concurrent settles for the same tenant+rider+week only.
  PERFORM pg_advisory_xact_lock(
    hashtext(p_restaurant_id::text || '|' || p_rider_id::text || '|' || p_week_start::text)
  );

  SELECT total_amount INTO v_prev
  FROM public.rider_settlements
  WHERE restaurant_id = p_restaurant_id
    AND rider_id = p_rider_id
    AND week_start = p_week_start
  FOR UPDATE;
  IF NOT FOUND THEN
    v_prev := 0;
  END IF;

  v_delta := p_total_amount - v_prev;
  v_base_pay := GREATEST(0, COALESCE(p_delivered_base_pay, 0));
  v_return_pay := GREATEST(0, COALESCE(p_delivered_return_pay, 0));
  v_peak_pay := GREATEST(0, COALESCE(p_delivered_peak_pay, 0));

  INSERT INTO public.rider_settlements
    (restaurant_id, rider_id, week_start, week_end, total_deliveries,
     total_earnings, total_bonus, total_amount,
     delivered_base_pay, delivered_return_pay, delivered_peak_pay,
     notes, settled_at)
  VALUES
    (p_restaurant_id, p_rider_id, p_week_start, p_week_end, p_total_deliveries,
     p_total_earnings, p_total_bonus, p_total_amount,
     v_base_pay, v_return_pay, v_peak_pay,
     p_notes, now())
  ON CONFLICT (restaurant_id, rider_id, week_start)
  DO UPDATE SET
    week_end = EXCLUDED.week_end,
    total_deliveries = EXCLUDED.total_deliveries,
    total_earnings = EXCLUDED.total_earnings,
    total_bonus = EXCLUDED.total_bonus,
    total_amount = EXCLUDED.total_amount,
    delivered_base_pay = EXCLUDED.delivered_base_pay,
    delivered_return_pay = EXCLUDED.delivered_return_pay,
    delivered_peak_pay = EXCLUDED.delivered_peak_pay,
    notes = EXCLUDED.notes,
    settled_at = EXCLUDED.settled_at;

  IF v_delta <> 0 THEN
    UPDATE public.riders
    SET total_settled = COALESCE(total_settled, 0) + v_delta
    WHERE id = p_rider_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'settle_rider_week: rider not found';
    END IF;
  END IF;

  RETURN v_delta;
END;
$$;

ALTER FUNCTION public.settle_rider_week(
  uuid, uuid, date, date, integer, numeric, numeric, numeric, text, numeric, numeric, numeric
) SET search_path = public, pg_temp;

-- Revoke & drop the replaced 9-arg signature so PostgREST named-arg calls
-- cannot hit overload ambiguity; keep any pre-S2 8-arg signature revoked.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'settle_rider_week'
      AND p.pronargs = 9
  ) THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.settle_rider_week(
      uuid, uuid, date, date, integer, numeric, numeric, numeric, text
    ) FROM PUBLIC, anon, authenticated, service_role';
    EXECUTE 'DROP FUNCTION IF EXISTS public.settle_rider_week(
      uuid, uuid, date, date, integer, numeric, numeric, numeric, text
    )';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'settle_rider_week'
      AND p.pronargs = 8
  ) THEN
    EXECUTE 'REVOKE ALL ON FUNCTION public.settle_rider_week(
      uuid, date, date, integer, numeric, numeric, numeric, text
    ) FROM PUBLIC, anon, authenticated, service_role';
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.settle_rider_week(
  uuid, uuid, date, date, integer, numeric, numeric, numeric, text, numeric, numeric, numeric
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.settle_rider_week(
  uuid, uuid, date, date, integer, numeric, numeric, numeric, text, numeric, numeric, numeric
) TO service_role;
