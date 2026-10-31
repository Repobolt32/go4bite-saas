-- Run ONCE on the CENTRAL license Supabase project (NOT the per-restaurant clone).
-- Adds plan/quota fields read by src/lib/license.ts getLicensePlanInfo().
-- Safe in any order vs. app deploy: the app treats missing fields as legacy/unlimited.

ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS plan_id TEXT,
  ADD COLUMN IF NOT EXISTS included_orders INTEGER,
  ADD COLUMN IF NOT EXISTS overage_rate NUMERIC(6, 2),
  ADD COLUMN IF NOT EXISTS price_locked BOOLEAN NOT NULL DEFAULT false,
  -- S12: stored price a locked-in restaurant keeps paying. Without this
  -- column `price_locked` is a label and the dashboard falls back to the
  -- code-side plan price.
  ADD COLUMN IF NOT EXISTS locked_price_inr NUMERIC(10, 2);

-- Optional: assign existing restaurants to a plan (uncomment and edit per restaurant).
-- Plan ids: 'starter' (250) | 'growth' (1000) | 'pro' (unlimited) | 'enterprise' (custom)
-- UPDATE public.restaurants
--   SET plan_id = 'starter', included_orders = 250, overage_rate = 2.50
--   WHERE plan_id IS NULL;
