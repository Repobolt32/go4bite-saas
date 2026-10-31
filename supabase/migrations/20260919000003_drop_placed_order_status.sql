-- BUG-065: Remove legacy 'placed' status from orders_order_status_check (BUG-024 removed its only consumer)
-- Live constraint before this migration (verified 2026-09-18):
--   ('created','placed','confirmed','preparing','ready','accepted','out_for_delivery','delivered','cancelled')
-- After: ('created','confirmed','preparing','ready','out_for_delivery','delivered','cancelled')
-- NOTE: 'accepted' is also dropped. It was never written by app code and no
-- function body references it; the stale value is removed for the same reason as 'placed'.

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_order_status_check;

ALTER TABLE public.orders ADD CONSTRAINT orders_order_status_check CHECK (order_status IN ('created','confirmed','preparing','ready','out_for_delivery','delivered','cancelled'));
