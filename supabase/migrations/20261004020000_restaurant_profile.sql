-- 2026-10-04 restaurant profile: owner-kept business/tax fields stored
-- server-side for the owner's records only (never surfaced outside Settings).
-- Keyed by restaurants.id (the deployment tenant id used by
-- getDeploymentTenantId). RLS enabled with NO policies:
-- anon/authenticated get zero row access; only service_role reads/writes.
-- service-role only, mirrors restaurant_payment_settings
CREATE TABLE IF NOT EXISTS public.restaurant_profile (
  restaurant_id UUID PRIMARY KEY REFERENCES public.restaurants (id) ON DELETE CASCADE,
  name TEXT,
  email TEXT,
  phone TEXT,
  address TEXT,
  city TEXT,
  state TEXT,
  pincode TEXT,
  gstin TEXT,
  fssai_license TEXT,
  iso_license TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.restaurant_profile ENABLE ROW LEVEL SECURITY;
