-- P3 / M5: rider memberships, join codes, settlement re-key, location tenant.
--
-- riders stays the global identity. rider_memberships is the tenant link and
-- per-tenant revocation epoch. The migration is restaurant-neutral.
--
-- Drift note (Task 0, 2026-11-28): the test project already carried an
-- out-of-band M5 skeleton (memberships/join codes, tenant-aware RPCs). This
-- migration is written to converge that clone additively: missing plan columns
-- are added, the weaker join-code liveness index is replaced, and equivalent
-- indexes already present are left in place. No row data is deleted.

-- ---------------------------------------------------------------------------
-- rider_memberships
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rider_memberships (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id UUID NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disconnected')),
  token_version INTEGER NOT NULL DEFAULT 0,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Out-of-band clone used started_at instead of joined_at. Keep the legacy
-- column (no destructive rename) and add/backfill the canonical one.
ALTER TABLE public.rider_memberships
  ADD COLUMN IF NOT EXISTS joined_at TIMESTAMPTZ NOT NULL DEFAULT now();

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'rider_memberships' AND column_name = 'started_at'
  ) THEN
    EXECUTE 'UPDATE public.rider_memberships SET joined_at = started_at WHERE joined_at > started_at';
  END IF;
END $$;

-- Out-of-band clones allowed a third status ('expired') that the canonical
-- model does not use. Tighten the check only when no row would be rejected.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.rider_memberships'::regclass
      AND conname = 'rider_memberships_status_check'
      AND pg_get_constraintdef(oid) LIKE '%expired%'
  ) AND NOT EXISTS (
    SELECT 1 FROM public.rider_memberships WHERE status NOT IN ('active','disconnected')
  ) THEN
    ALTER TABLE public.rider_memberships DROP CONSTRAINT rider_memberships_status_check;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.rider_memberships'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%status%'
  ) THEN
    ALTER TABLE public.rider_memberships
      ADD CONSTRAINT rider_memberships_status_check
      CHECK (status IN ('active','disconnected'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS rider_memberships_rider_restaurant_key
  ON public.rider_memberships (rider_id, restaurant_id);
CREATE UNIQUE INDEX IF NOT EXISTS rider_one_active_membership
  ON public.rider_memberships (rider_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS rider_memberships_restaurant_status_idx
  ON public.rider_memberships (restaurant_id, status);

-- ---------------------------------------------------------------------------
-- rider_join_codes (hash-only; plaintext never stored or logged)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.rider_join_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Out-of-band clone predates revocation.
ALTER TABLE public.rider_join_codes
  ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS rider_join_codes_restaurant_hash_key
  ON public.rider_join_codes (restaurant_id, code_hash);

-- The clone's one-live index ignored revoked_at, so revoking a code still
-- blocked the next one. Replace it with the plan predicate.
DROP INDEX IF EXISTS public.rider_join_codes_one_live;
CREATE UNIQUE INDEX IF NOT EXISTS rider_join_codes_one_live
  ON public.rider_join_codes (restaurant_id)
  WHERE consumed_at IS NULL AND revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS rider_join_codes_restaurant_expiry_idx
  ON public.rider_join_codes (restaurant_id, expires_at DESC);

-- ---------------------------------------------------------------------------
-- rider_settlements: re-key by tenant. Backfill is deterministic and the
-- NOT NULL step is guarded so a clone with unmapped legacy rows still applies.
-- ---------------------------------------------------------------------------
ALTER TABLE public.rider_settlements
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;

UPDATE public.rider_settlements rs
SET restaurant_id = m.restaurant_id
FROM (
  SELECT rider_id, MIN(restaurant_id::text)::uuid AS restaurant_id
  FROM public.rider_memberships
  GROUP BY rider_id
  HAVING COUNT(DISTINCT restaurant_id) = 1
) m
WHERE rs.restaurant_id IS NULL AND rs.rider_id = m.rider_id;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rider_settlements WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.rider_settlements ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
END $$;

DROP INDEX IF EXISTS public.idx_rider_settlements_rider_week;
-- The out-of-band clone shipped an equivalent unique index under this name.
DROP INDEX IF EXISTS public.idx_rider_settlements_tenant_rider_week;
CREATE UNIQUE INDEX IF NOT EXISTS rider_settlements_restaurant_rider_week_key
  ON public.rider_settlements (restaurant_id, rider_id, week_start);
CREATE INDEX IF NOT EXISTS rider_settlements_restaurant_week_idx
  ON public.rider_settlements (restaurant_id, week_start DESC);

-- ---------------------------------------------------------------------------
-- rider_locations: stamp the tenant that was being worked for.
-- ---------------------------------------------------------------------------
ALTER TABLE public.rider_locations
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;

UPDATE public.rider_locations rl
SET restaurant_id = rm.restaurant_id
FROM public.rider_memberships rm
WHERE rl.restaurant_id IS NULL AND rm.rider_id = rl.rider_id AND rm.status = 'active';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.rider_locations WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.rider_locations ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS rider_locations_restaurant_rider_created_idx
  ON public.rider_locations (restaurant_id, rider_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Deny-by-default for client roles; service_role bypasses RLS. No anon or
-- authenticated policy is added. Existing rider_locations/rider_settlements
-- policies stay untouched (P5 owns the lockdown).
-- ---------------------------------------------------------------------------
ALTER TABLE public.rider_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rider_join_codes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.rider_memberships FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.rider_join_codes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.rider_memberships TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.rider_join_codes TO service_role;
