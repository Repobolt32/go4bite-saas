-- Owner-editable rider payout (rider-only; customer delivery fee unchanged).
-- Slabs: <=2 km, >2-3.5 km, then per-km for the whole trip above 3.5 km.
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS rider_pay_up_to_2_km NUMERIC(10,2) NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS rider_pay_up_to_3_5_km NUMERIC(10,2) NOT NULL DEFAULT 40,
  ADD COLUMN IF NOT EXISTS rider_pay_per_km NUMERIC(10,2) NOT NULL DEFAULT 12;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_app_settings_rider_payout'
  ) THEN
    ALTER TABLE public.app_settings
      ADD CONSTRAINT chk_app_settings_rider_payout CHECK (
        rider_pay_up_to_2_km > 0
        AND rider_pay_up_to_3_5_km > 0
        AND rider_pay_per_km > 0
        AND rider_pay_per_km * 3.5 >= rider_pay_up_to_3_5_km
      );
  END IF;
END $$;
