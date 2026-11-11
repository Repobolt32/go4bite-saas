-- M1: tenant registry. Additive + replay-safe; restaurant-neutral (no seeded tenants).
ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS slug TEXT,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'INR',
  ADD COLUMN IF NOT EXISTS custom_domain TEXT;

-- Drift fix (REPORT §3): onboardingActions.ts + database.types.ts expect these
-- local plan columns; no repo migration creates them. Nullable + additive.
ALTER TABLE public.restaurants
  ADD COLUMN IF NOT EXISTS plan_id TEXT,
  ADD COLUMN IF NOT EXISTS included_orders INTEGER,
  ADD COLUMN IF NOT EXISTS overage_rate NUMERIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'restaurants_status_check') THEN
    ALTER TABLE public.restaurants
      ADD CONSTRAINT restaurants_status_check
      CHECK (status IN ('active', 'suspended', 'closed'));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS restaurants_slug_key
  ON public.restaurants (lower(slug))
  WHERE slug IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS restaurants_custom_domain_key
  ON public.restaurants (lower(custom_domain))
  WHERE custom_domain IS NOT NULL;

-- Minimal provisioning RPC (extended in M6 with owner account + settings + starter menu).
CREATE OR REPLACE FUNCTION public.provision_tenant(
  p_slug TEXT,
  p_name TEXT,
  p_latitude NUMERIC DEFAULT NULL,
  p_longitude NUMERIC DEFAULT NULL
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_slug TEXT := lower(trim(p_slug));
  v_id UUID;
BEGIN
  IF v_slug IS NULL OR v_slug = '' OR v_slug !~ '^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$' THEN
    RAISE EXCEPTION 'provision_tenant: invalid slug "%"', p_slug;
  END IF;
  IF EXISTS (SELECT 1 FROM public.restaurants WHERE lower(slug) = v_slug) THEN
    RAISE EXCEPTION 'provision_tenant: slug "%" already exists', v_slug;
  END IF;
  INSERT INTO public.restaurants (name, slug, latitude, longitude)
  VALUES (p_name, v_slug, p_latitude, p_longitude)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

ALTER FUNCTION public.provision_tenant(text, text, numeric, numeric)
  SET search_path = public;

REVOKE ALL ON FUNCTION public.provision_tenant(text, text, numeric, numeric)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_tenant(text, text, numeric, numeric)
  TO service_role;
