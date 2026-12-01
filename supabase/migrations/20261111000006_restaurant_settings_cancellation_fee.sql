-- Adds the owner-configurable flat cancellation fee (INR) charged when an
-- order is cancelled after cooking has started (stage 1-3 in the ladder).
-- Per-tenant on restaurant_settings_v2 (never the legacy singleton).
ALTER TABLE public.restaurant_settings_v2
  ADD COLUMN IF NOT EXISTS cancellation_fee NUMERIC DEFAULT 0;

ALTER TABLE public.restaurant_settings_v2
  DROP CONSTRAINT IF EXISTS cancellation_fee_non_negative;

ALTER TABLE public.restaurant_settings_v2
  ADD CONSTRAINT cancellation_fee_non_negative CHECK (cancellation_fee IS NULL OR cancellation_fee >= 0);
