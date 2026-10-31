-- Workstream B: owner-tunable delivery fee slabs (app_settings, restaurant-neutral).
-- Defaults mirror src/lib/deliveryFee.ts DEFAULT_DELIVERY_FEE_CONFIG (30/35/45 + 15/7).
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS delivery_fee_upto_2_km NUMERIC(10,2) NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS delivery_fee_upto_3_km NUMERIC(10,2) NOT NULL DEFAULT 35,
  ADD COLUMN IF NOT EXISTS delivery_fee_upto_5_km NUMERIC(10,2) NOT NULL DEFAULT 45,
  ADD COLUMN IF NOT EXISTS delivery_fee_after_5_base NUMERIC(10,2) NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS delivery_fee_after_5_per_km NUMERIC(10,2) NOT NULL DEFAULT 7;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_app_settings_delivery_fee') THEN
    ALTER TABLE public.app_settings ADD CONSTRAINT chk_app_settings_delivery_fee CHECK (
      delivery_fee_upto_2_km >= 1 AND delivery_fee_upto_2_km <= 10000
      AND delivery_fee_upto_3_km >= 1 AND delivery_fee_upto_3_km <= 10000
      AND delivery_fee_upto_5_km >= 1 AND delivery_fee_upto_5_km <= 10000
      AND delivery_fee_after_5_base >= 0 AND delivery_fee_after_5_base <= 10000
      AND delivery_fee_after_5_per_km >= 1 AND delivery_fee_after_5_per_km <= 10000
      AND delivery_fee_upto_2_km <= delivery_fee_upto_3_km
      AND delivery_fee_upto_3_km <= delivery_fee_upto_5_km
    );
  END IF;
END $$;

COMMENT ON COLUMN public.app_settings.delivery_fee_upto_2_km IS 'Customer delivery fee for distances <= 2 km (owner-tunable, whole rupees)';
COMMENT ON COLUMN public.app_settings.delivery_fee_upto_3_km IS 'Customer delivery fee for distances <= 3 km (owner-tunable)';
COMMENT ON COLUMN public.app_settings.delivery_fee_upto_5_km IS 'Customer delivery fee for distances <= 5 km (owner-tunable)';
COMMENT ON COLUMN public.app_settings.delivery_fee_after_5_base IS 'Flat rupee base for distances beyond 5 km';
COMMENT ON COLUMN public.app_settings.delivery_fee_after_5_per_km IS 'Per-km rate (ceiled distance) for distances beyond 5 km';
