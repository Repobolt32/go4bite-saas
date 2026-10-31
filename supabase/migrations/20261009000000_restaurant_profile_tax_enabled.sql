-- GST breakup toggle for printed bills (restaurant-neutral; on by owner choice).
-- Inclusive pricing: enabling the toggle only changes what the bill SHOWS,
-- never order totals or payment amounts.
ALTER TABLE public.restaurant_profile
  ADD COLUMN IF NOT EXISTS tax_enabled BOOLEAN NOT NULL DEFAULT false;
