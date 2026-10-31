-- R-2/R-3: rider handback handshake. The rider verifies the handover at the
-- restaurant with an OTP (owner displays it); the stamp is an audit trail —
-- only the owner's confirm/force-close resolves the return. Restaurant-neutral.

ALTER TABLE public.order_returns
  ADD COLUMN IF NOT EXISTS handed_back_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.order_return_otps (
  order_id     UUID PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  otp_code     TEXT NOT NULL,
  otp_code_enc TEXT,
  attempts     INTEGER NOT NULL DEFAULT 0,
  expires_at   TIMESTAMPTZ,
  locked_until TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_return_otps_expires
  ON public.order_return_otps(expires_at);

ALTER TABLE public.order_return_otps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_return_otps FROM PUBLIC, anon, authenticated;
