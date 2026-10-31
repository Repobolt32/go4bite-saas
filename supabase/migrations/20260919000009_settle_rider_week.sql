-- HUNT-008: settleWeeklyPayout did upsert + separate increment_rider_settlement,
-- so two concurrent settles both read previous=0 and both credit the full
-- amount (live repro: total_settled=100 vs ledger_sum=50, expected 50).
-- Fix: single atomic authority settle_rider_week() — advisory xact lock on
-- (rider, week), read previous total FOR UPDATE, upsert the settlement row,
-- apply only the delta to riders.total_settled in the same transaction.

CREATE OR REPLACE FUNCTION public.settle_rider_week(
  p_rider_id UUID,
  p_week_start DATE,
  p_week_end DATE,
  p_total_deliveries INTEGER,
  p_total_earnings NUMERIC,
  p_total_bonus NUMERIC,
  p_total_amount NUMERIC,
  p_notes TEXT
) RETURNS NUMERIC
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_prev NUMERIC := 0;
  v_delta NUMERIC;
BEGIN
  -- Serialize concurrent settles for the same rider+week.
  PERFORM pg_advisory_xact_lock(hashtext(p_rider_id::text || '|' || p_week_start::text));

  SELECT total_amount INTO v_prev
  FROM public.rider_settlements
  WHERE rider_id = p_rider_id AND week_start = p_week_start
  FOR UPDATE;
  IF NOT FOUND THEN
    v_prev := 0;
  END IF;

  v_delta := p_total_amount - v_prev;

  INSERT INTO public.rider_settlements
    (rider_id, week_start, week_end, total_deliveries, total_earnings,
     total_bonus, total_amount, notes, settled_at)
  VALUES
    (p_rider_id, p_week_start, p_week_end, p_total_deliveries, p_total_earnings,
     p_total_bonus, p_total_amount, p_notes, now())
  ON CONFLICT (rider_id, week_start)
  DO UPDATE SET
    week_end = EXCLUDED.week_end,
    total_deliveries = EXCLUDED.total_deliveries,
    total_earnings = EXCLUDED.total_earnings,
    total_bonus = EXCLUDED.total_bonus,
    total_amount = EXCLUDED.total_amount,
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

ALTER FUNCTION public.settle_rider_week(uuid, date, date, integer, numeric, numeric, numeric, text)
  SET search_path = public;

REVOKE ALL ON FUNCTION public.settle_rider_week(uuid, date, date, integer, numeric, numeric, numeric, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_rider_week(uuid, date, date, integer, numeric, numeric, numeric, text)
  TO service_role;
