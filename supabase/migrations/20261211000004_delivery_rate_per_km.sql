-- S2-02: one per-tenant delivery rate.
--
-- Additive and restaurant-neutral. The customer delivery fee and the rider's
-- pay are the same number, computed as:
--   under 2 km: max(₹20, ceil(km) * rate)
--   2 km or more: ceil(km) * rate
--
-- The rate is stored on the tenant's own settings row. The former global
-- app_settings slab fee/payout values are no longer read at runtime; their
-- columns are left in place (no destructive migration) for the S6 cleanup.
-- Existing tenant rows adopt the proposed ₹12/started-km default.

ALTER TABLE public.restaurant_settings_v2
  ADD COLUMN IF NOT EXISTS delivery_rate_per_km INTEGER NOT NULL DEFAULT 12;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'delivery_rate_per_km_valid'
  ) THEN
    ALTER TABLE public.restaurant_settings_v2
      ADD CONSTRAINT delivery_rate_per_km_valid
      CHECK (delivery_rate_per_km >= 1 AND delivery_rate_per_km <= 1000);
  END IF;
END;
$$;
