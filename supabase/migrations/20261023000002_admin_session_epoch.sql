-- P15: admin sessions must be revocable on password change and logout.
-- Riders already carry a token_version epoch; the owner JWT had a fixed 24h
-- TTL with no server-side invalidation. A single-row counter keeps this
-- restaurant-neutral and independent of owner_credentials (env-password
-- deployments may not have a credentials row yet).

CREATE TABLE IF NOT EXISTS public.admin_session_state (
  id TEXT PRIMARY KEY,
  token_version INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.admin_session_state (id, token_version)
VALUES ('global', 0)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.admin_session_state ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_session_state FROM anon, authenticated;
GRANT ALL ON TABLE public.admin_session_state TO service_role;

CREATE OR REPLACE FUNCTION public.bump_admin_session_version()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v integer;
BEGIN
  UPDATE public.admin_session_state
     SET token_version = token_version + 1,
         updated_at = now()
   WHERE id = 'global'
   RETURNING token_version INTO v;

  IF v IS NULL THEN
    INSERT INTO public.admin_session_state (id, token_version)
    VALUES ('global', 1)
    ON CONFLICT (id) DO UPDATE
      SET token_version = public.admin_session_state.token_version + 1,
          updated_at = now()
    RETURNING token_version INTO v;
  END IF;

  RETURN v;
END;
$$;

REVOKE ALL ON FUNCTION public.bump_admin_session_version() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bump_admin_session_version() TO service_role;
