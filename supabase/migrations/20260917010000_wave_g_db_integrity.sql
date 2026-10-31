-- BUG-020 (wave G): DB integrity hardening.
-- Part 1: foreign keys on orders (batch_id missing entirely, rider_id bare).

-- Live audit 2026-09-12 found 2 orphan rows (batch_id pointing at batches that
-- no longer exist). Clear them first so ADD CONSTRAINT cannot fail.
UPDATE public.orders
SET batch_id = NULL
WHERE batch_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.batches b WHERE b.id = orders.batch_id);

-- RESTRICT chosen deliberately: nothing in the app deletes batches, and if a
-- deletion is ever attempted it must fail loudly rather than cascade through
-- orders or silently orphan them.
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_batch_id_fkey;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_batch_id_fkey
  FOREIGN KEY (batch_id) REFERENCES public.batches(id)
  ON DELETE RESTRICT;

-- Existing orders_rider_id_fkey was created bare (no ON DELETE action = NO
-- ACTION default, implicit and undocumented). Recreate explicitly as RESTRICT
-- so the data-loss guarantee is visible in schema. IF EXISTS keeps the
-- migration idempotent (this file is re-run on every deploy).
ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_rider_id_fkey;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_rider_id_fkey
  FOREIGN KEY (rider_id) REFERENCES public.riders(id)
  ON DELETE RESTRICT;

-- Part 2: CHECK constraints — money and quantity columns can never go negative.
-- Live audit 2026-09-12: zero violating rows in every column below, so plain
-- ADD CONSTRAINT is safe.
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_delivery_fee_check;
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_rider_earning_check;
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_discount_amount_check;
ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_total_amount_check,
  ADD CONSTRAINT orders_total_amount_check CHECK (total_amount >= 0),
  ADD CONSTRAINT orders_delivery_fee_check CHECK (delivery_fee >= 0),
  ADD CONSTRAINT orders_rider_earning_check CHECK (rider_earning >= 0),
  ADD CONSTRAINT orders_discount_amount_check CHECK (discount_amount >= 0);

ALTER TABLE public.riders DROP CONSTRAINT IF EXISTS riders_total_deliveries_check;
ALTER TABLE public.riders DROP CONSTRAINT IF EXISTS riders_total_earnings_check;
ALTER TABLE public.riders DROP CONSTRAINT IF EXISTS riders_total_settled_check;
ALTER TABLE public.riders
  ADD CONSTRAINT riders_total_deliveries_check CHECK (total_deliveries >= 0),
  ADD CONSTRAINT riders_total_earnings_check CHECK (total_earnings >= 0),
  ADD CONSTRAINT riders_total_settled_check CHECK (total_settled >= 0);

ALTER TABLE public.rider_settlements DROP CONSTRAINT IF EXISTS rider_settlements_total_deliveries_check;
ALTER TABLE public.rider_settlements DROP CONSTRAINT IF EXISTS rider_settlements_total_earnings_check;
ALTER TABLE public.rider_settlements DROP CONSTRAINT IF EXISTS rider_settlements_total_bonus_check;
ALTER TABLE public.rider_settlements DROP CONSTRAINT IF EXISTS rider_settlements_total_amount_check;
ALTER TABLE public.rider_settlements
  ADD CONSTRAINT rider_settlements_total_deliveries_check
    CHECK (total_deliveries >= 0),
  ADD CONSTRAINT rider_settlements_total_earnings_check
    CHECK (total_earnings >= 0),
  ADD CONSTRAINT rider_settlements_total_bonus_check
    CHECK (total_bonus >= 0),
  ADD CONSTRAINT rider_settlements_total_amount_check
    CHECK (total_amount >= 0);
