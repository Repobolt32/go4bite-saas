-- The 'awaiting_pickup_otp' order_state was declared in 20261018 but no code
-- path ever wrote it; both dispatch RPCs only accept 'ready', so a row in it
-- could never progress. Move any manual leftovers to the real pre-dispatch
-- state and shrink the CHECK. The awaiting_pickup_otp_at timestamp column is
-- intentionally kept: it is audit/backfill data, not a state.
UPDATE public.orders
   SET order_status = 'ready'
 WHERE order_status = 'awaiting_pickup_otp';

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_order_status_check;
ALTER TABLE public.orders ADD CONSTRAINT orders_order_status_check
  CHECK (order_status IN (
    'created', 'confirmed', 'preparing', 'ready',
    'out_for_delivery', 'delivered', 'cancelled'
  ));
