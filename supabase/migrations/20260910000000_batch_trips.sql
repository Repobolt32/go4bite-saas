-- Phase 1 (batch delivery): wake `batches` as an audit log + add `orders.batch_index`.
-- Source: batch_todo.md §7 (canonical SQL). Additive-only, idempotent.
-- NOTE: `batches.status` (default 'pending') already exists; MVP leaves it untouched.

-- Canonical: wake `batches` as an audit log (MVP). Idempotent.
ALTER TABLE public.batches
  ADD COLUMN IF NOT EXISTS rider_id UUID REFERENCES public.riders(id),
  ADD COLUMN IF NOT EXISTS order_ids UUID[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS stop_order JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS trip_distance_km NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS trip_dead_miles NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS created_by TEXT,              -- admin id/phone that confirmed
  ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
-- NOTE: `status` (default 'pending') already exists; MVP leaves it untouched.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS batch_index INTEGER;           -- 1|2 within trip (NULL = solo)

CREATE INDEX IF NOT EXISTS idx_batches_rider_created
  ON public.batches (rider_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_batch_id
  ON public.orders (batch_id) WHERE batch_id IS NOT NULL;
-- RLS: keep service_role-only (already in place; lockdown migration).
-- `join_batch` is created in Phase 2 (§9.2) and must additionally:
--   REVOKE ALL ON FUNCTION public.join_batch(...) FROM anon, authenticated;
-- Enforced idempotently below so the rule holds for whatever signature Phase 2 uses.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT oid FROM pg_proc
    WHERE proname = 'join_batch' AND pronamespace = 'public'::regnamespace
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon, authenticated', r.oid::regprocedure);
  END LOOP;
END
$$;
