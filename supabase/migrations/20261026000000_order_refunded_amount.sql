-- R-9: persist the provider's lifetime refunded amount so the customer/owner UI
-- can show the EXACT refunded figure, including partial-then-retry flows.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS refunded_amount NUMERIC(12,2);
