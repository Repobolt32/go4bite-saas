-- M6 (S4-01): accounts, per-restaurant memberships, platform admins, and the
-- atomic credential-free provisioning RPC.
--
-- accounts is the global person identity (one row per email). restaurant_members
-- is tenant-scoped and primary-keyed by (restaurant_id, account_id), carrying the
-- role, status, and its own revocation epoch. platform_admins is the global
-- platform-operator identity extension with its own revocation epoch.
--
-- All three tables are deny-all for anon/authenticated (RLS enabled with no
-- policies plus an explicit REVOKE) and service_role-only. restaurant-neutral:
-- no seeded accounts, memberships, or admins.
--
-- provision_tenant keeps its legacy four-argument overload (M1) callable until
-- the admin-auth cutover retires the legacy setup path. The six-argument overload
-- is the SaaS provisioning path: it creates the restaurant, settings, profile,
-- payment placeholder, owner account (or reuses an existing account), owner
-- membership, and starter menu in ONE transaction. It accepts only slug, name,
-- owner email, owner password hash, settings, and menu - never a database URL,
-- service key, or publishable key.
--
-- p_settings shape (all keys optional; unknown keys are ignored):
--   { "delivery_enabled": bool, "max_delivery_radius": number,
--     "prep_time_minutes": int, "auto_reject_minutes": int,
--     "min_order_amount": number, "open_time": "HH:MM",
--     "close_time": "HH:MM", "rating_display_threshold": int }
-- p_menu shape (array of categories; unknown keys are ignored):
--   [{ "name": text, "display_order": int, "is_active": bool,
--      "items": [{ "name": text, "price": number, "is_veg": bool,
--                  "is_available": bool, "description": text,
--                  "tags": jsonb }] }]

CREATE TABLE IF NOT EXISTS public.accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  token_version INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT accounts_status_check CHECK (status IN ('active', 'disabled'))
);

-- One account per normalized email. Emails are compared case-insensitively and
-- with surrounding whitespace ignored, so ` Foo@Example.com ` and
-- `foo@example.com` are the same account.
CREATE UNIQUE INDEX IF NOT EXISTS accounts_email_normalized_key
  ON public.accounts (lower(btrim(email)));

ALTER TABLE public.accounts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.accounts FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.accounts TO service_role;

CREATE TABLE IF NOT EXISTS public.restaurant_members (
  restaurant_id UUID NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, account_id),
  CONSTRAINT restaurant_members_role_check CHECK (role IN ('owner', 'staff')),
  CONSTRAINT restaurant_members_status_check CHECK (status IN ('active', 'disabled'))
);

-- The restaurant switcher lists every restaurant for one account.
CREATE INDEX IF NOT EXISTS idx_restaurant_members_account
  ON public.restaurant_members (account_id);

ALTER TABLE public.restaurant_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.restaurant_members FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.restaurant_members TO service_role;

CREATE TABLE IF NOT EXISTS public.platform_admins (
  account_id UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  token_version INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_admins FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.platform_admins TO service_role;

DROP TRIGGER IF EXISTS update_accounts_updated_at ON public.accounts;
CREATE TRIGGER update_accounts_updated_at
  BEFORE UPDATE ON public.accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_restaurant_members_updated_at ON public.restaurant_members;
CREATE TRIGGER update_restaurant_members_updated_at
  BEFORE UPDATE ON public.restaurant_members
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

DROP TRIGGER IF EXISTS update_platform_admins_updated_at ON public.platform_admins;
CREATE TRIGGER update_platform_admins_updated_at
  BEFORE UPDATE ON public.platform_admins
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();

-- SaaS provisioning: one atomic, credential-free transaction. All six
-- parameters are required; the legacy four-argument overload remains separate.
CREATE OR REPLACE FUNCTION public.provision_tenant(
  p_slug TEXT,
  p_name TEXT,
  p_owner_email TEXT,
  p_owner_password_hash TEXT,
  p_settings JSONB,
  p_menu JSONB
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_slug TEXT := lower(trim(p_slug));
  v_email TEXT := lower(trim(p_owner_email));
  v_name TEXT := btrim(p_name);
  v_id UUID;
  v_account_id UUID;
  v_account_created BOOLEAN := false;
  v_category JSONB;
  v_item JSONB;
  v_category_id UUID;
  v_category_index INTEGER := 0;
  v_category_name TEXT;
  v_item_name TEXT;
  v_price NUMERIC;
BEGIN
  IF v_slug IS NULL OR v_slug = '' OR v_slug !~ '^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$' THEN
    RAISE EXCEPTION 'provision_tenant: invalid slug "%"', p_slug;
  END IF;
  IF v_name IS NULL OR v_name = '' THEN
    RAISE EXCEPTION 'provision_tenant: name is required';
  END IF;
  IF v_email IS NULL OR v_email = '' THEN
    RAISE EXCEPTION 'provision_tenant: owner email is required';
  END IF;
  IF p_settings IS NOT NULL AND jsonb_typeof(p_settings) <> 'object' THEN
    RAISE EXCEPTION 'provision_tenant: settings must be a JSON object';
  END IF;
  IF p_menu IS NOT NULL AND jsonb_typeof(p_menu) <> 'array' THEN
    RAISE EXCEPTION 'provision_tenant: menu must be a JSON array';
  END IF;
  IF EXISTS (SELECT 1 FROM public.restaurants WHERE lower(slug) = v_slug) THEN
    RAISE EXCEPTION 'provision_tenant: slug "%" already exists', v_slug;
  END IF;

  INSERT INTO public.restaurants (name, slug)
  VALUES (v_name, v_slug)
  RETURNING id INTO v_id;

  INSERT INTO public.restaurant_settings_v2 (
    restaurant_id,
    delivery_enabled,
    max_delivery_radius,
    prep_time_minutes,
    auto_reject_minutes,
    min_order_amount,
    open_time,
    close_time,
    rating_display_threshold
  ) VALUES (
    v_id,
    COALESCE((p_settings->>'delivery_enabled')::boolean, true),
    COALESCE((p_settings->>'max_delivery_radius')::numeric, 7),
    COALESCE((p_settings->>'prep_time_minutes')::integer, 20),
    COALESCE((p_settings->>'auto_reject_minutes')::integer, 5),
    COALESCE((p_settings->>'min_order_amount')::numeric, 0),
    NULLIF(p_settings->>'open_time', '')::time,
    NULLIF(p_settings->>'close_time', '')::time,
    COALESCE((p_settings->>'rating_display_threshold')::integer, 3)
  );

  INSERT INTO public.restaurant_profile (restaurant_id, name)
  VALUES (v_id, v_name)
  ON CONFLICT (restaurant_id) DO NOTHING;

  INSERT INTO public.restaurant_payment_settings (restaurant_id)
  VALUES (v_id)
  ON CONFLICT (restaurant_id) DO NOTHING;

  SELECT id INTO v_account_id
    FROM public.accounts
   WHERE lower(btrim(email)) = v_email;

  IF v_account_id IS NULL THEN
    IF p_owner_password_hash IS NULL OR btrim(p_owner_password_hash) = '' THEN
      RAISE EXCEPTION 'provision_tenant: owner password hash is required for a new account';
    END IF;
    INSERT INTO public.accounts (email, password_hash)
    VALUES (v_email, p_owner_password_hash)
    RETURNING id INTO v_account_id;
    v_account_created := true;
  END IF;

  INSERT INTO public.restaurant_members (restaurant_id, account_id, role, status)
  VALUES (v_id, v_account_id, 'owner', 'active');

  IF p_menu IS NOT NULL THEN
    FOR v_category IN SELECT value FROM jsonb_array_elements(p_menu) LOOP
      IF jsonb_typeof(v_category) <> 'object' THEN
        RAISE EXCEPTION 'provision_tenant: each menu category must be an object';
      END IF;
      v_category_name := btrim(v_category->>'name');
      IF v_category_name IS NULL OR v_category_name = '' THEN
        RAISE EXCEPTION 'provision_tenant: menu category name is required';
      END IF;

      INSERT INTO public.categories (restaurant_id, name, display_order, is_active)
      VALUES (
        v_id,
        v_category_name,
        COALESCE((v_category->>'display_order')::integer, v_category_index),
        COALESCE((v_category->>'is_active')::boolean, true)
      )
      RETURNING id INTO v_category_id;
      v_category_index := v_category_index + 1;

      IF v_category ? 'items' AND jsonb_typeof(v_category->'items') <> 'array' THEN
        RAISE EXCEPTION 'provision_tenant: menu category items must be an array';
      END IF;

      FOR v_item IN
        SELECT value FROM jsonb_array_elements(COALESCE(v_category->'items', '[]'::jsonb))
      LOOP
        IF jsonb_typeof(v_item) <> 'object' THEN
          RAISE EXCEPTION 'provision_tenant: each menu item must be an object';
        END IF;
        v_item_name := btrim(v_item->>'name');
        v_price := (v_item->>'price')::numeric;
        IF v_item_name IS NULL OR v_item_name = '' THEN
          RAISE EXCEPTION 'provision_tenant: menu item name is required';
        END IF;
        IF v_price IS NULL THEN
          RAISE EXCEPTION 'provision_tenant: menu item "%" requires a price', v_item_name;
        END IF;

        INSERT INTO public.menu_items (
          restaurant_id,
          category_id,
          name,
          price,
          is_available,
          is_veg,
          description,
          tags
        ) VALUES (
          v_id,
          v_category_id,
          v_item_name,
          v_price,
          COALESCE((v_item->>'is_available')::boolean, true),
          COALESCE((v_item->>'is_veg')::boolean, true),
          NULLIF(btrim(v_item->>'description'), ''),
          COALESCE(v_item->'tags', '[]'::jsonb)
        );
      END LOOP;
    END LOOP;
  END IF;

  RETURN jsonb_build_object(
    'restaurant_id', v_id,
    'account_id', v_account_id,
    'account_created', v_account_created
  );
END;
$$;

ALTER FUNCTION public.provision_tenant(TEXT, TEXT, TEXT, TEXT, JSONB, JSONB)
  SET search_path = public, pg_temp;

REVOKE ALL ON FUNCTION public.provision_tenant(TEXT, TEXT, TEXT, TEXT, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_tenant(TEXT, TEXT, TEXT, TEXT, JSONB, JSONB)
  TO service_role;
