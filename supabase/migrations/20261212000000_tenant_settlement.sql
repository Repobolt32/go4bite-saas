-- S2-09: tenant-scoped settlement.
--
-- A settlement row is keyed (restaurant_id, rider_id, week_start), written by
-- a tenant-aware atomic RPC. The advisory lock includes the tenant, so two
-- restaurants can settle the same rider and week independently without
-- colliding, while concurrent settles for one tenant still converge through
-- the delta.
--
-- Additive and restaurant-neutral: one nullable tenant column (pre-S2 rows
-- have no unambiguous restaurant and stay NULL; every new row is written with
-- p_restaurant_id), the unique key swap the S2 spec requires, and a new
-- function signature. The old signature is revoked so no caller can bypass
-- the tenant. No data rewrite and no table/column removal.

-- ---------------------------------------------------------------------------
-- 1. Tenant column and key. The old (rider_id, week_start) unique index would
--    reject the same rider+week at a second restaurant, so it is replaced by
--    the tenant composite.
-- ---------------------------------------------------------------------------
ALTER TABLE public.rider_settlements
  ADD COLUMN IF NOT EXISTS restaurant_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'rider_settlements_restaurant_id_fkey'
      AND conrelid = 'public.rider_settlements'::regclass
  ) THEN
    ALTER TABLE public.rider_settlements
      ADD CONSTRAINT rider_settlements_restaurant_id_fkey
      FOREIGN KEY (restaurant_id)
      REFERENCES public.restaurants(id)
      ON DELETE RESTRICT;
  END IF;
END;
$$;

-- Legacy pre-S2 rows have no tenant. Backfill only when the database is
-- unambiguously single-restaurant, exactly like orders in
-- 20260930000000_orders_restaurant_id.sql. A multi-tenant database keeps them
-- NULL: guessing a tenant would violate A-vs-B isolation.
UPDATE public.rider_settlements s
SET restaurant_id = r.id
FROM (SELECT id FROM public.restaurants) r
WHERE s.restaurant_id IS NULL
  AND (SELECT count(*) FROM public.restaurants) = 1;

-- Live may carry the old key as a table constraint or as the plain unique
-- index created by the original migration. Drop the constraint first so an
-- index it owns is not still protected when the index drop runs.
ALTER TABLE public.rider_settlements
  DROP CONSTRAINT IF EXISTS rider_settlements_rider_id_week_start_key;
DROP INDEX IF EXISTS public.idx_rider_settlements_rider_week;

CREATE UNIQUE INDEX IF NOT EXISTS rider_settlements_restaurant_rider_week_key
  ON public.rider_settlements (restaurant_id, rider_id, week_start);

CREATE INDEX IF NOT EXISTS idx_rider_settlements_restaurant_week
  ON public.rider_settlements (restaurant_id, week_start DESC);

-- S2 money model: a capped return penalty can exceed a week's payable
-- earnings. The net settlement (and the global rider aggregate) may then go
-- negative — the rider owes the difference — so the pre-S2 non-negative
-- guards on the settlement net and the aggregate are replaced. Delivered
-- earnings themselves remain non-negative.
ALTER TABLE public.rider_settlements
  DROP CONSTRAINT IF EXISTS rider_settlements_total_earnings_check,
  DROP CONSTRAINT IF EXISTS rider_settlements_total_amount_check;

ALTER TABLE public.riders
  DROP CONSTRAINT IF EXISTS riders_total_settled_check;

-- ---------------------------------------------------------------------------
-- 2. Tenant-aware atomic settle. p_restaurant_id is required; the advisory
--    lock and the upsert key both include it. riders.total_settled stays a
--    global identity aggregate (every tenant's ledger contributes its delta).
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
  p_notes TEXT
) RETURNS NUMERIC
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_prev NUMERIC := 0;
  v_delta NUMERIC;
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

  INSERT INTO public.rider_settlements
    (restaurant_id, rider_id, week_start, week_end, total_deliveries,
     total_earnings, total_bonus, total_amount, notes, settled_at)
  VALUES
    (p_restaurant_id, p_rider_id, p_week_start, p_week_end, p_total_deliveries,
     p_total_earnings, p_total_bonus, p_total_amount, p_notes, now())
  ON CONFLICT (restaurant_id, rider_id, week_start)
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

ALTER FUNCTION public.settle_rider_week(
  uuid, uuid, date, date, integer, numeric, numeric, numeric, text
) SET search_path = public, pg_temp;

-- The pre-S2 (8-argument) signature has no tenant and must not be callable.
-- It may already be gone on a database where the migration runner dropped it.
DO $$
BEGIN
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
  uuid, uuid, date, date, integer, numeric, numeric, numeric, text
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.settle_rider_week(
  uuid, uuid, date, date, integer, numeric, numeric, numeric, text
) TO service_role;
