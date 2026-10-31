-- Part A: pickup OTP gate. Adds one order status, an arrival timestamp, and a
-- dedicated OTP table so the code can never be read through an `orders.*`
-- select (rider-facing reads use select('*')). Restaurant-neutral.

ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_order_status_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_order_status_check
  CHECK (order_status IN (
    'created','confirmed','preparing','ready','awaiting_pickup_otp',
    'out_for_delivery','delivered','cancelled'
  ));

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS awaiting_pickup_otp_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.order_pickup_otps (
  order_id     UUID PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  otp_code     TEXT NOT NULL,
  attempts     INTEGER NOT NULL DEFAULT 0,
  expires_at   TIMESTAMPTZ NOT NULL,
  locked_until TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_pickup_otps_expires
  ON public.order_pickup_otps(expires_at);

ALTER TABLE public.order_pickup_otps ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Service role manages pickup otps" ON public.order_pickup_otps;
CREATE POLICY "Service role manages pickup otps"
  ON public.order_pickup_otps FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');
REVOKE ALL ON public.order_pickup_otps FROM PUBLIC, anon, authenticated;
