-- VC-2.4a: pickup codes are bearer secrets. `otp_code` stores a keyed hash
-- (bound to the order id); `otp_code_enc` holds an AES-256-GCM sealed copy
-- solely so the owner dashboard can display the code. A DB dump without the
-- env secret reveals neither the code nor a directly usable verifier.
ALTER TABLE public.order_pickup_otps
  ADD COLUMN IF NOT EXISTS otp_code_enc TEXT;

COMMENT ON COLUMN public.order_pickup_otps.otp_code IS
  'HMAC-SHA256(order_id:code) — never the plaintext pickup code (VC-2.4a)';
COMMENT ON COLUMN public.order_pickup_otps.otp_code_enc IS
  'AES-256-GCM sealed pickup code for owner display; key lives in PICKUP_OTP_SECRET/JWT_SECRET';
