-- Release-to-owner anchor (upstream #40, ADR-0002/0004).
-- Online orders anchor the free-cancel/release window on payment capture;
-- COD orders anchor on creation. Additive and restaurant-neutral.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
