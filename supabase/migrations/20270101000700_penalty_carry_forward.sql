-- #210 (ADR 0002 prerequisite): penalty carry-forward with cash-paid
-- settlements and tenant-scoped outstanding debt.
--
-- Extends saas settlement with:
--   1. Explicit applied-penalty markers on order_returns so each return
--      penalty is deducted at most once across every settlement/week.
--   2. A tenant-keyed debt balance table, rider_debt_balances, keyed by
--      (restaurant_id, rider_id). This intentionally diverges from upstream's
--      global riders.outstanding_penalty_debt so one rider serving two
--      restaurants has two independent balances (A-vs-B isolation).
--   3. Carry-forward semantics in the existing tenant-parameterized 12-arg
--      settle_rider_week: every unapplied tenant penalty is applied
--      regardless of the week it was confirmed; cash paid is max(0, net);
--      unabsorbed penalty becomes positive outstanding debt; a penalty-only
--      week settles as ₹0 cash plus debt; re-settling converges without
--      double-applying a penalty or debt.
--
-- Additive and restaurant-neutral: nullable marker columns, a new table,
-- NOT VALID non-negative checks for new settlement rows (legacy rows with
-- NULL snapshots or negative stored nets stay readable), and a replaced
-- function body with the existing 12-argument signature. No table/column
-- drop, no data rewrite, no destructive migration.

-- ---------------------------------------------------------------------------
-- 1. Applied-penalty marker on order_returns.
--    penalty_applied_settlement_id is intentionally polymorphic (a legacy
--    rider_settlements.id now; a ledger settlement-request id later), so it
--    carries no foreign key.
-- ---------------------------------------------------------------------------
ALTER TABLE public.order_returns
  ADD COLUMN IF NOT EXISTS penalty_applied_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS penalty_applied_settlement_id UUID;

CREATE INDEX IF NOT EXISTS idx_order_returns_unapplied_penalty
  ON public.order_returns (restaurant_id, rider_id)
  WHERE penalty_amount > 0
    AND penalty_applied_at IS NULL
    AND penalty_applied_settlement_id IS NULL;

-- ---------------------------------------------------------------------------
-- 2. Tenant-keyed outstanding penalty debt balance.
--    Zero/absent row means no debt. A rider at two restaurants has one row
--    per restaurant and the balances never mix.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rider_debt_balances (
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE RESTRICT,
  rider_id UUID NOT NULL REFERENCES public.riders(id) ON DELETE RESTRICT,
  outstanding_penalty_debt NUMERIC(10,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, rider_id),
  CONSTRAINT rider_debt_balances_outstanding_penalty_debt_check
    CHECK (outstanding_penalty_debt >= 0)
);

CREATE INDEX IF NOT EXISTS idx_rider_debt_balances_rider
  ON public.rider_debt_balances (rider_id);

ALTER TABLE public.rider_debt_balances ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Service role manages rider debt balances"
  ON public.rider_debt_balances;
CREATE POLICY "Service role manages rider debt balances"
  ON public.rider_debt_balances FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');
REVOKE ALL ON public.rider_debt_balances FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.rider_debt_balances TO service_role;

DROP TRIGGER IF EXISTS update_rider_debt_balances_updated_at
  ON public.rider_debt_balances;
CREATE TRIGGER update_rider_debt_balances_updated_at
  BEFORE UPDATE ON public.rider_debt_balances
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ---------------------------------------------------------------------------
-- 3. Cash-paid / gross settlement amounts are never negative for new or
--    updated rows. NOT VALID keeps pre-existing legacy rows (which could
--    store a negative net, or negative total_earnings before this fix)
--    readable and untouched. Both checks are enforced on all new writes.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'rider_settlements_total_amount_check'
       AND conrelid = 'public.rider_settlements'::regclass
  ) THEN
    ALTER TABLE public.rider_settlements
      ADD CONSTRAINT rider_settlements_total_amount_check
      CHECK (total_amount >= 0) NOT VALID;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'rider_settlements_total_earnings_check'
       AND conrelid = 'public.rider_settlements'::regclass
  ) THEN
    ALTER TABLE public.rider_settlements
      ADD CONSTRAINT rider_settlements_total_earnings_check
      CHECK (total_earnings >= 0) NOT VALID;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Tenant-aware atomic settle with ADR 0002 carry-forward.
--
--    p_total_earnings is the GROSS credited earnings for the week (delivered
--    + payable cancelled legs); penalties and carried debt are deducted here
--    atomically so the paid amount can never go negative and each penalty is
--    marked applied exactly once.
--
--    p_total_amount is retained for signature compatibility with the existing
--    12-arg overload and is ignored: the stored amount is cash actually paid.
--
--    Lock order: advisory xact lock on tenant+rider (serializes every week
--    for that tenant+rider because debt and the unapplied-penalty pool are
--    shared across weeks), then the tenant debt balance row FOR UPDATE, then
--    the prior settlement row FOR UPDATE, then the unapplied penalty rows
--    FOR UPDATE. riders.total_settled is updated last as the existing global
--    cash aggregate.
-- ---------------------------------------------------------------------------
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
  v_current_debt NUMERIC := 0;
  v_prev_id UUID;
  v_prev_paid NUMERIC := 0;
  v_prev_gross NUMERIC := 0;
  v_prev_penalties NUMERIC := 0;
  v_base_debt NUMERIC := 0;
  v_new_penalties NUMERIC := 0;
  v_gross NUMERIC;
  v_net NUMERIC;
  v_paid NUMERIC;
  v_debt NUMERIC;
  v_delta NUMERIC;
  v_settlement_id UUID;
  v_ids UUID[] := '{}';
  v_row RECORD;
  v_has_prev BOOLEAN := FALSE;
  v_base_pay NUMERIC;
  v_return_pay NUMERIC;
  v_peak_pay NUMERIC;
  v_updated INTEGER;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'settle_rider_week: p_restaurant_id is required';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.restaurants r WHERE r.id = p_restaurant_id) THEN
    RAISE EXCEPTION 'settle_rider_week: unknown restaurant';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.riders r WHERE r.id = p_rider_id) THEN
    RAISE EXCEPTION 'settle_rider_week: rider not found';
  END IF;

  -- Serialize all settlements for this tenant+rider: outstanding debt and the
  -- pool of unapplied penalties are shared across weeks for the same tenant.
  PERFORM pg_advisory_xact_lock(
    hashtext('settle_rider_week|' || p_restaurant_id::text || '|' || p_rider_id::text)
  );

  -- Seed then lock the tenant-scoped balance row. A rider at another
  -- restaurant has a separate row and settlement never touches it.
  INSERT INTO public.rider_debt_balances
    (restaurant_id, rider_id, outstanding_penalty_debt)
  VALUES
    (p_restaurant_id, p_rider_id, 0)
  ON CONFLICT (restaurant_id, rider_id) DO NOTHING;

  SELECT outstanding_penalty_debt
    INTO v_current_debt
    FROM public.rider_debt_balances
   WHERE restaurant_id = p_restaurant_id
     AND rider_id = p_rider_id
     FOR UPDATE;

  SELECT id, total_amount, total_earnings
    INTO v_prev_id, v_prev_paid, v_prev_gross
    FROM public.rider_settlements
   WHERE restaurant_id = p_restaurant_id
     AND rider_id = p_rider_id
     AND week_start = p_week_start
     FOR UPDATE;
  v_has_prev := FOUND;

  IF v_has_prev THEN
    SELECT COALESCE(SUM(penalty_amount), 0)
      INTO v_prev_penalties
      FROM public.order_returns
     WHERE restaurant_id = p_restaurant_id
       AND rider_id = p_rider_id
       AND penalty_applied_settlement_id = v_prev_id;

    -- Reconstruct the debt that existed before this week was settled so a
    -- retry/re-settle reproduces the same net instead of charging it twice.
    -- This may legitimately be negative once later settlements absorbed this
    -- week's shortfall; do not clamp it.
    v_base_debt := v_prev_gross - v_prev_penalties - v_prev_paid + v_current_debt;
  ELSE
    v_base_debt := v_current_debt;
  END IF;

  -- Penalties are not week-scoped: every tenant penalty not yet applied is
  -- deducted in this rider's next settlement, however old it is.
  FOR v_row IN
    SELECT id, penalty_amount
      FROM public.order_returns
     WHERE restaurant_id = p_restaurant_id
       AND rider_id = p_rider_id
       AND penalty_amount > 0
       AND penalty_applied_at IS NULL
       AND penalty_applied_settlement_id IS NULL
     ORDER BY id
       FOR UPDATE
  LOOP
    v_new_penalties := v_new_penalties + v_row.penalty_amount;
    v_ids := array_append(v_ids, v_row.id);
  END LOOP;

  -- Cash paid = max(0, net); unabsorbed penalty = positive carried debt.
  v_gross := GREATEST(0, COALESCE(p_total_earnings, 0));
  v_net := v_gross - v_base_debt - v_prev_penalties - v_new_penalties;
  v_paid := GREATEST(0, v_net);
  v_debt := GREATEST(0, -v_net);

  v_base_pay := GREATEST(0, COALESCE(p_delivered_base_pay, 0));
  v_return_pay := GREATEST(0, COALESCE(p_delivered_return_pay, 0));
  v_peak_pay := GREATEST(0, COALESCE(p_delivered_peak_pay, 0));

  IF v_has_prev THEN
    v_settlement_id := v_prev_id;
    v_delta := v_paid - v_prev_paid;
    UPDATE public.rider_settlements
       SET week_end = p_week_end,
           total_deliveries = COALESCE(p_total_deliveries, 0),
           total_earnings = v_gross,
           total_bonus = COALESCE(p_total_bonus, 0),
           total_amount = v_paid,
           delivered_base_pay = v_base_pay,
           delivered_return_pay = v_return_pay,
           delivered_peak_pay = v_peak_pay,
           notes = p_notes,
           settled_at = now()
     WHERE id = v_settlement_id
       AND restaurant_id = p_restaurant_id;
  ELSE
    v_delta := v_paid;
    INSERT INTO public.rider_settlements
      (restaurant_id, rider_id, week_start, week_end, total_deliveries,
       total_earnings, total_bonus, total_amount,
       delivered_base_pay, delivered_return_pay, delivered_peak_pay,
       notes, settled_at)
    VALUES
      (p_restaurant_id, p_rider_id, p_week_start, p_week_end,
       COALESCE(p_total_deliveries, 0),
       v_gross, COALESCE(p_total_bonus, 0), v_paid,
       v_base_pay, v_return_pay, v_peak_pay,
       p_notes, now())
    RETURNING id INTO v_settlement_id;
  END IF;

  IF array_length(v_ids, 1) IS NOT NULL THEN
    UPDATE public.order_returns
       SET penalty_applied_at = now(),
           penalty_applied_settlement_id = v_settlement_id
     WHERE id = ANY(v_ids)
       AND restaurant_id = p_restaurant_id
       AND rider_id = p_rider_id
       AND penalty_applied_at IS NULL
       AND penalty_applied_settlement_id IS NULL;
    GET DIAGNOSTICS v_updated = ROW_COUNT;
    IF v_updated <> array_length(v_ids, 1) THEN
      RAISE EXCEPTION 'settle_rider_week: penalty application raced';
    END IF;
  END IF;

  IF v_delta <> 0 THEN
    UPDATE public.riders
       SET total_settled = COALESCE(total_settled, 0) + v_delta
     WHERE id = p_rider_id;
  END IF;

  UPDATE public.rider_debt_balances
     SET outstanding_penalty_debt = v_debt,
         updated_at = now()
   WHERE restaurant_id = p_restaurant_id
     AND rider_id = p_rider_id;

  RETURN v_delta;
END;
$$;

ALTER FUNCTION public.settle_rider_week(
  uuid, uuid, date, date, integer, numeric, numeric, numeric, text, numeric, numeric, numeric
) SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.settle_rider_week(
  uuid, uuid, date, date, integer, numeric, numeric, numeric, text, numeric, numeric, numeric
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.settle_rider_week(
  uuid, uuid, date, date, integer, numeric, numeric, numeric, text, numeric, numeric, numeric
) TO service_role;
