-- 2026-10-04 payment settings: owner-pasted Razorpay credentials stored
-- server-side so the shop owner never shares API keys with anyone.
-- Keyed by restaurants.id (the deployment tenant id used by
-- resolveRazorpayCredentials). RLS enabled with NO policies:
-- anon/authenticated get zero row access; only service_role reads/writes.
CREATE TABLE IF NOT EXISTS public.restaurant_payment_settings (
  restaurant_id UUID PRIMARY KEY REFERENCES public.restaurants (id) ON DELETE CASCADE,
  razorpay_key_id TEXT,
  razorpay_key_secret TEXT,
  webhook_secret TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.restaurant_payment_settings ENABLE ROW LEVEL SECURITY;
