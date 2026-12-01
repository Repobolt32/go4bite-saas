-- 2026-11-27 Phase 2 / Backlog Item 3: Admin and rider sign-in hardening
-- Durable auth throttling, owner TOTP, single-use recovery codes, replay guards.

-- 1. auth_throttle: durable cross-instance counters
CREATE TABLE IF NOT EXISTS public.auth_throttle (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.auth_throttle ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auth_throttle FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.auth_throttle TO service_role;

-- 2. owner_totp: per-tenant owner TOTP settings
CREATE TABLE IF NOT EXISTS public.owner_totp (
  restaurant_id UUID PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  secret_encrypted TEXT NOT NULL,
  confirmed_at TIMESTAMPTZ,
  last_used_step BIGINT NOT NULL DEFAULT -1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.owner_totp ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.owner_totp FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.owner_totp TO service_role;

-- 3. owner_recovery_codes: 8 single-use recovery codes per tenant generation
CREATE TABLE IF NOT EXISTS public.owner_recovery_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT uq_owner_recovery_codes_tenant_hash UNIQUE (restaurant_id, code_hash)
);

CREATE INDEX IF NOT EXISTS idx_owner_recovery_codes_tenant
  ON public.owner_recovery_codes (restaurant_id);

ALTER TABLE public.owner_recovery_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.owner_recovery_codes FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.owner_recovery_codes TO service_role;

-- RPC: consume_auth_attempt
CREATE OR REPLACE FUNCTION public.consume_auth_attempt(
  p_key TEXT,
  p_limit INTEGER,
  p_window_seconds INTEGER,
  p_lock_seconds INTEGER
) RETURNS TABLE (
  allowed BOOLEAN,
  remaining INTEGER,
  retry_after_seconds INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_failures INTEGER;
  v_window_started_at TIMESTAMPTZ;
  v_locked_until TIMESTAMPTZ;
BEGIN
  -- Insert key with 0 failures if it does not exist
  INSERT INTO public.auth_throttle (key, failures, window_started_at, updated_at)
  VALUES (p_key, 0, now(), now())
  ON CONFLICT (key) DO NOTHING;

  -- Lock row for update
  SELECT failures, window_started_at, locked_until
    INTO v_failures, v_window_started_at, v_locked_until
    FROM public.auth_throttle
   WHERE key = p_key
     FOR UPDATE;

  -- If currently locked
  IF v_locked_until IS NOT NULL AND v_locked_until > now() THEN
    allowed := false;
    remaining := 0;
    retry_after_seconds := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_locked_until - now())))::int);
    RETURN NEXT;
    RETURN;
  END IF;

  -- If window has elapsed or an old lock has expired, reset window
  IF (v_window_started_at + (p_window_seconds * interval '1 second') <= now()) OR (v_locked_until IS NOT NULL AND v_locked_until <= now()) THEN
    v_failures := 0;
    v_window_started_at := now();
    v_locked_until := NULL;
  END IF;

  -- Increment failures
  v_failures := v_failures + 1;

  IF v_failures >= p_limit THEN
    v_locked_until := now() + (p_lock_seconds * interval '1 second');
    UPDATE public.auth_throttle
       SET failures = v_failures,
           window_started_at = v_window_started_at,
           locked_until = v_locked_until,
           updated_at = now()
     WHERE key = p_key;

    allowed := false;
    remaining := 0;
    retry_after_seconds := p_lock_seconds;
    RETURN NEXT;
    RETURN;
  ELSE
    UPDATE public.auth_throttle
       SET failures = v_failures,
           window_started_at = v_window_started_at,
           locked_until = NULL,
           updated_at = now()
     WHERE key = p_key;

    allowed := true;
    remaining := p_limit - v_failures;
    retry_after_seconds := 0;
    RETURN NEXT;
    RETURN;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.consume_auth_attempt(TEXT, INTEGER, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_auth_attempt(TEXT, INTEGER, INTEGER, INTEGER) TO service_role;

-- RPC: clear_auth_attempts
CREATE OR REPLACE FUNCTION public.clear_auth_attempts(p_key TEXT)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  DELETE FROM public.auth_throttle WHERE key = p_key;
END;
$$;

REVOKE ALL ON FUNCTION public.clear_auth_attempts(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clear_auth_attempts(TEXT) TO service_role;

-- RPC: consume_totp_step (tenant-scoped anti-replay)
CREATE OR REPLACE FUNCTION public.consume_totp_step(
  p_restaurant_id UUID,
  p_step BIGINT
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.owner_totp
     SET last_used_step = p_step,
         updated_at = now()
   WHERE restaurant_id = p_restaurant_id
     AND confirmed_at IS NOT NULL
     AND last_used_step < p_step;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN (v_count > 0);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_totp_step(UUID, BIGINT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_totp_step(UUID, BIGINT) TO service_role;

-- RPC: consume_owner_recovery_code (tenant-scoped single-use recovery code)
CREATE OR REPLACE FUNCTION public.consume_owner_recovery_code(
  p_restaurant_id UUID,
  p_code_hash TEXT
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  IF p_restaurant_id IS NULL OR p_code_hash IS NULL OR length(btrim(p_code_hash)) = 0 THEN
    RETURN false;
  END IF;

  UPDATE public.owner_recovery_codes
     SET used_at = now()
   WHERE restaurant_id = p_restaurant_id
     AND code_hash = p_code_hash
     AND used_at IS NULL;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN (v_count > 0);
END;
$$;

REVOKE ALL ON FUNCTION public.consume_owner_recovery_code(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_owner_recovery_code(UUID, TEXT) TO service_role;
