-- Migration: 20261210000001_cancellation_policy.sql
-- S1-05: owner cancellation policy (flat or percentage, default percentage 40).
--
-- Additive and restaurant-neutral:
--   * restaurant_settings_v2 gains the fee type; existing rows adopt the
--     `percentage` default rather than being rewritten.
--   * the fee value column keeps its meaning and its new-row default becomes
--     40 so a fresh tenant starts on the 40% policy.
--   * orders gains the applied-fee audit amount written by the cancel path.
-- No table/column drops and no destructive data rewrite.

ALTER TABLE public.restaurant_settings_v2
  ADD COLUMN IF NOT EXISTS cancellation_fee_type TEXT NOT NULL DEFAULT 'percentage';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'cancellation_fee_type_valid'
  ) THEN
    ALTER TABLE public.restaurant_settings_v2
      ADD CONSTRAINT cancellation_fee_type_valid
      CHECK (cancellation_fee_type IN ('flat', 'percentage'));
  END IF;
END;
$$;

-- Fresh tenants default to the 40% policy. Existing explicitly configured
-- values (including 0) are left untouched.
ALTER TABLE public.restaurant_settings_v2
  ALTER COLUMN cancellation_fee SET DEFAULT 40;

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS cancellation_fee_amount NUMERIC(10,2);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'orders_cancellation_fee_amount_non_negative'
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_cancellation_fee_amount_non_negative
      CHECK (cancellation_fee_amount IS NULL OR cancellation_fee_amount >= 0);
  END IF;
END;
$$;
