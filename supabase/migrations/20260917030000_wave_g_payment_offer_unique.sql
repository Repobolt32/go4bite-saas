-- BUG-032: duplicate razorpay_order_id among orders can silently charge the
-- wrong order. Enforce uniqueness. Probed live: zero existing duplicates.
-- (NULLs allowed for COD orders; plain UNIQUE permits multiple NULLs.)

CREATE UNIQUE INDEX IF NOT EXISTS orders_razorpay_order_id_key
  ON public.orders (razorpay_order_id);

-- BUG-029 DB half: enforce one active offer per type at the DB level.
-- Probed live: zero existing violations.

CREATE UNIQUE INDEX IF NOT EXISTS offers_one_active_per_type_key
  ON public.offers (type)
  WHERE active;
