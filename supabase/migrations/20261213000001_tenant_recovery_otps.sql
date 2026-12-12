-- WhatsApp order recovery: tenant-bound OTP storage, rate limits, and atomic
-- verification RPCs.
--
-- Ported from the single-tenant source migration. The only behavioural change
-- is tenancy: every OTP row records the restaurant it was issued for, and the
-- pending/failure/consume RPCs require that restaurant. A code issued on one
-- storefront cannot mint a session for another.
--
-- Rate limits stay global by phone and by IP (they intentionally count across
-- tenants): one phone must not receive 3 codes per tenant, and one IP must not
-- get 10 codes per tenant. The unique pending index is likewise global, so a
-- phone has at most one live code at a time. Requesting a new code invalidates
-- any prior pending code for that phone, regardless of which tenant issued it.
--
-- Additive and restaurant-neutral: no per-restaurant values, no DROP, no data
-- rewrite.

CREATE TABLE IF NOT EXISTS public.recovery_otps (
  id            UUID PRIMARY KEY,
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  phone_local   TEXT NOT NULL CHECK (phone_local ~ '^[0-9]{10}$'),
  phone_e164    TEXT NOT NULL,
  code_hash     TEXT NOT NULL,
  attempts      INTEGER NOT NULL DEFAULT 0,
  max_attempts  INTEGER NOT NULL DEFAULT 3,
  expires_at    TIMESTAMPTZ NOT NULL,
  consumed_at   TIMESTAMPTZ,
  request_ip    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_recovery_otps_tenant_phone_created
  ON public.recovery_otps(restaurant_id, phone_local, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_recovery_otps_phone_created
  ON public.recovery_otps(phone_local, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_recovery_otps_ip_created
  ON public.recovery_otps(request_ip, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_recovery_otps_expires
  ON public.recovery_otps(expires_at);
-- One live code per phone across tenants. Global on purpose.
CREATE UNIQUE INDEX IF NOT EXISTS idx_recovery_otps_pending_phone
  ON public.recovery_otps(phone_local) WHERE consumed_at IS NULL;

ALTER TABLE public.recovery_otps ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.recovery_otps FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.recovery_otps TO service_role;

-- 1. Issue a new recovery OTP with per-tenant+phone advisory lock, global rate
--    limits, and prior-code invalidation.
CREATE OR REPLACE FUNCTION public.issue_recovery_otp(
  p_restaurant_id UUID,
  p_id UUID,
  p_phone_local TEXT,
  p_phone_e164 TEXT,
  p_code_hash TEXT,
  p_request_ip TEXT,
  p_ttl_seconds INTEGER DEFAULT 300,
  p_max_attempts INTEGER DEFAULT 3
) RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_phone_count INTEGER;
  v_ip_count INTEGER;
  v_ip TEXT;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'issue_recovery_otp: p_restaurant_id is required';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.restaurants r WHERE r.id = p_restaurant_id) THEN
    RAISE EXCEPTION 'issue_recovery_otp: unknown restaurant';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext(p_restaurant_id::text || '|' || p_phone_local));

  -- Global phone limit: 3 requests per 15 minutes across every tenant.
  SELECT COUNT(*)::INTEGER
    INTO v_phone_count
    FROM public.recovery_otps
   WHERE phone_local = p_phone_local
     AND created_at > now() - interval '15 minutes';

  IF v_phone_count >= 3 THEN
    RETURN 'phone_rate_limited';
  END IF;

  v_ip := NULLIF(btrim(p_request_ip), '');
  IF v_ip IS NOT NULL THEN
    -- Global IP limit: 10 requests per hour across every tenant.
    SELECT COUNT(*)::INTEGER
      INTO v_ip_count
      FROM public.recovery_otps
     WHERE request_ip = v_ip
       AND created_at > now() - interval '1 hour';

    IF v_ip_count >= 10 THEN
      RETURN 'ip_rate_limited';
    END IF;
  END IF;

  -- The pending index is global by phone, so invalidate every prior pending
  -- code for this phone, not just this tenant's.
  UPDATE public.recovery_otps
     SET consumed_at = now()
   WHERE phone_local = p_phone_local
     AND consumed_at IS NULL;

  INSERT INTO public.recovery_otps (
    id,
    restaurant_id,
    phone_local,
    phone_e164,
    code_hash,
    max_attempts,
    expires_at,
    request_ip
  ) VALUES (
    p_id,
    p_restaurant_id,
    p_phone_local,
    p_phone_e164,
    p_code_hash,
    COALESCE(p_max_attempts, 3),
    now() + make_interval(secs => COALESCE(p_ttl_seconds, 300)),
    v_ip
  );

  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.issue_recovery_otp(UUID, UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_recovery_otp(UUID, UUID, TEXT, TEXT, TEXT, TEXT, INTEGER, INTEGER)
  TO service_role;

-- 2. Fetch the active pending recovery OTP for a tenant + phone.
CREATE OR REPLACE FUNCTION public.get_pending_recovery_otp(
  p_restaurant_id UUID,
  p_phone_local TEXT
) RETURNS TABLE (
  id UUID,
  code_hash TEXT,
  attempts INTEGER,
  max_attempts INTEGER,
  expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY
  SELECT r.id, r.code_hash, r.attempts, r.max_attempts, r.expires_at
    FROM public.recovery_otps r
   WHERE r.restaurant_id = p_restaurant_id
     AND r.phone_local = p_phone_local
     AND r.consumed_at IS NULL
   ORDER BY r.created_at DESC
   LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.get_pending_recovery_otp(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_pending_recovery_otp(UUID, TEXT)
  TO service_role;

-- 3. Record a failed verification attempt and lock once max_attempts is reached.
CREATE OR REPLACE FUNCTION public.record_recovery_otp_failure(
  p_restaurant_id UUID,
  p_id UUID
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.recovery_otps
     SET attempts = attempts + 1,
         consumed_at = CASE
           WHEN attempts + 1 >= max_attempts THEN now()
           ELSE NULL
         END
   WHERE id = p_id
     AND restaurant_id = p_restaurant_id
     AND consumed_at IS NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.record_recovery_otp_failure(UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_recovery_otp_failure(UUID, UUID)
  TO service_role;

-- 4. Atomically consume a valid, unconsumed, unexpired, non-locked OTP.
CREATE OR REPLACE FUNCTION public.consume_recovery_otp(
  p_restaurant_id UUID,
  p_id UUID
) RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  UPDATE public.recovery_otps
     SET consumed_at = now()
   WHERE id = p_id
     AND restaurant_id = p_restaurant_id
     AND consumed_at IS NULL
     AND expires_at > now()
     AND attempts < max_attempts;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN (v_count > 0);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_recovery_otp(UUID, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_recovery_otp(UUID, UUID)
  TO service_role;
