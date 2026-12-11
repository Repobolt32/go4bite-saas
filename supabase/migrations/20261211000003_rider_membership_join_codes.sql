-- S2-01: rider membership and join codes.
--
-- Additive and restaurant-neutral. A rider stays a global identity; a
-- membership row joins that rider to one tenant. `(rider_id, restaurant_id)`
-- is unique and a partial unique index allows at most one ACTIVE membership
-- per rider, so a rider cannot be dispatched by two tenants at once.
--
-- Join codes store an HMAC hash only (the plaintext is returned to the owner
-- once and never persisted). At most one live code exists per tenant.
--
-- No drops, renames, or data rewrites. NOT NULL on pre-existing columns stays
-- in S6; the columns on these brand-new tables are NOT NULL by construction.

-- ---------------------------------------------------------------------------
-- 1. Tenant membership.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rider_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id UUID NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disconnected')),
  membership_epoch INTEGER NOT NULL DEFAULT 1,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS rider_memberships_rider_restaurant_key
  ON public.rider_memberships (rider_id, restaurant_id);

-- The final guard for the one-active-restaurant rule. Two concurrent redeems
-- at different tenants race on this index; exactly one can win.
CREATE UNIQUE INDEX IF NOT EXISTS rider_memberships_one_active_per_rider
  ON public.rider_memberships (rider_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_rider_memberships_restaurant_status
  ON public.rider_memberships (restaurant_id, status);

ALTER TABLE public.rider_memberships ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rider_memberships FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Join codes. Only the hash is stored; the plaintext never reaches the DB.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rider_join_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  created_by TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One live (unconsumed, unrevoked) code per tenant. Generation revokes any
-- previous live row before inserting the new one.
CREATE UNIQUE INDEX IF NOT EXISTS rider_join_codes_one_live_per_tenant
  ON public.rider_join_codes (restaurant_id)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_rider_join_codes_restaurant_expiry
  ON public.rider_join_codes (restaurant_id, expires_at);

ALTER TABLE public.rider_join_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rider_join_codes FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Generate a join code. The caller supplies a tenant-bound HMAC hash and
--    the expiry; the RPC revokes the previous live code and inserts one row.
--    The plaintext code is never sent to the database.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_rider_join_code(
  p_restaurant_id UUID,
  p_code_hash TEXT,
  p_expires_at TIMESTAMPTZ,
  p_created_by TEXT DEFAULT NULL
) RETURNS TABLE (join_code_id UUID, expires_at TIMESTAMPTZ)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id UUID;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'create_rider_join_code: p_restaurant_id is required';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash = '' THEN
    RAISE EXCEPTION 'create_rider_join_code: p_code_hash is required';
  END IF;
  IF p_expires_at IS NULL OR p_expires_at <= now() THEN
    RAISE EXCEPTION 'create_rider_join_code: p_expires_at must be in the future';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.restaurants AS r WHERE r.id = p_restaurant_id) THEN
    RAISE EXCEPTION 'create_rider_join_code: unknown restaurant';
  END IF;

  UPDATE public.rider_join_codes
  SET revoked_at = now()
  WHERE restaurant_id = p_restaurant_id
    AND consumed_at IS NULL
    AND revoked_at IS NULL;

  INSERT INTO public.rider_join_codes (restaurant_id, code_hash, created_by, expires_at)
  VALUES (p_restaurant_id, p_code_hash, p_created_by, p_expires_at)
  RETURNING rider_join_codes.id INTO v_id;

  RETURN QUERY SELECT v_id, p_expires_at;
END;
$$;

ALTER FUNCTION public.create_rider_join_code(uuid, text, timestamptz, text)
  SET search_path = public;
REVOKE ALL ON FUNCTION public.create_rider_join_code(uuid, text, timestamptz, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_rider_join_code(uuid, text, timestamptz, text)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Redeem a live code. Redeeming is the approval: it creates an active
--    membership immediately, with no pending state.
--
--    Outcomes:
--      joined           -> active membership created/re-activated
--      already_member   -> the rider is already active at this tenant
--      active_elsewhere -> the rider must disconnect first
--      invalid_code     -> wrong, expired, consumed, revoked or other tenant
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.redeem_rider_join_code(
  p_restaurant_id UUID,
  p_rider_id UUID,
  p_code_hash TEXT
) RETURNS TABLE (outcome TEXT, membership_id UUID, epoch INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code_id UUID;
  v_membership public.rider_memberships%ROWTYPE;
  v_other_id UUID;
BEGIN
  IF p_restaurant_id IS NULL OR p_rider_id IS NULL THEN
    RAISE EXCEPTION 'redeem_rider_join_code: tenant and rider are required';
  END IF;
  IF p_code_hash IS NULL OR p_code_hash = '' THEN
    RAISE EXCEPTION 'redeem_rider_join_code: p_code_hash is required';
  END IF;

  SELECT m.* INTO v_membership
  FROM public.rider_memberships AS m
  WHERE m.rider_id = p_rider_id
    AND m.restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF v_membership.id IS NOT NULL AND v_membership.status = 'active' THEN
    RETURN QUERY SELECT 'already_member', v_membership.id, v_membership.membership_epoch;
    RETURN;
  END IF;

  SELECT m.id INTO v_other_id
  FROM public.rider_memberships AS m
  WHERE m.rider_id = p_rider_id
    AND m.status = 'active'
    AND m.restaurant_id <> p_restaurant_id
  LIMIT 1;

  IF v_other_id IS NOT NULL THEN
    RETURN QUERY SELECT 'active_elsewhere', NULL::UUID, NULL::INTEGER;
    RETURN;
  END IF;

  SELECT id INTO v_code_id
  FROM public.rider_join_codes
  WHERE restaurant_id = p_restaurant_id
    AND code_hash = p_code_hash
    AND consumed_at IS NULL
    AND revoked_at IS NULL
    AND expires_at > now()
  FOR UPDATE;

  IF v_code_id IS NULL THEN
    RETURN QUERY SELECT 'invalid_code', NULL::UUID, NULL::INTEGER;
    RETURN;
  END IF;

  UPDATE public.rider_join_codes
  SET consumed_at = now()
  WHERE id = v_code_id;

  IF v_membership.id IS NULL THEN
    INSERT INTO public.rider_memberships (rider_id, restaurant_id, status, membership_epoch)
    VALUES (p_rider_id, p_restaurant_id, 'active', 1)
    RETURNING * INTO v_membership;
  ELSE
    UPDATE public.rider_memberships
    SET status = 'active',
        joined_at = now(),
        ended_at = NULL,
        membership_epoch = v_membership.membership_epoch + 1,
        updated_at = now()
    WHERE id = v_membership.id
    RETURNING * INTO v_membership;
  END IF;

  RETURN QUERY SELECT 'joined', v_membership.id, v_membership.membership_epoch;
EXCEPTION WHEN unique_violation THEN
  -- The one-active index is the final guard for concurrent redeems.
  RETURN QUERY SELECT 'active_elsewhere', NULL::UUID, NULL::INTEGER;
END;
$$;

ALTER FUNCTION public.redeem_rider_join_code(uuid, uuid, text)
  SET search_path = public;
REVOKE ALL ON FUNCTION public.redeem_rider_join_code(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_rider_join_code(uuid, uuid, text)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Disconnect. Refused while the rider holds any active order in that
--    tenant. On success only the membership epoch moves; the global rider
--    identity (including riders.token_version) is untouched.
--
--    Outcomes:
--      disconnected     -> membership ended, epoch bumped
--      has_active_order -> reassign or complete the order first
--      not_member       -> no active membership at this tenant
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.disconnect_rider_membership(
  p_restaurant_id UUID,
  p_rider_id UUID
) RETURNS TABLE (outcome TEXT, epoch INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_membership public.rider_memberships%ROWTYPE;
BEGIN
  IF p_restaurant_id IS NULL OR p_rider_id IS NULL THEN
    RAISE EXCEPTION 'disconnect_rider_membership: tenant and rider are required';
  END IF;

  SELECT * INTO v_membership
  FROM public.rider_memberships
  WHERE rider_id = p_rider_id
    AND restaurant_id = p_restaurant_id
  FOR UPDATE;

  IF v_membership.id IS NULL OR v_membership.status <> 'active' THEN
    RETURN QUERY SELECT 'not_member', NULL::INTEGER;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.orders
    WHERE restaurant_id = p_restaurant_id
      AND rider_id = p_rider_id
      AND deleted_at IS NULL
      AND order_status NOT IN ('delivered', 'cancelled')
  ) THEN
    RETURN QUERY SELECT 'has_active_order', v_membership.membership_epoch;
    RETURN;
  END IF;

  UPDATE public.rider_memberships
  SET status = 'disconnected',
      ended_at = now(),
      membership_epoch = v_membership.membership_epoch + 1,
      updated_at = now()
  WHERE id = v_membership.id
  RETURNING membership_epoch INTO v_membership.membership_epoch;

  RETURN QUERY SELECT 'disconnected', v_membership.membership_epoch;
END;
$$;

ALTER FUNCTION public.disconnect_rider_membership(uuid, uuid)
  SET search_path = public;
REVOKE ALL ON FUNCTION public.disconnect_rider_membership(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.disconnect_rider_membership(uuid, uuid)
  TO service_role;
