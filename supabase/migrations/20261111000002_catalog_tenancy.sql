-- M3: catalog tenancy. Additive + replay-safe. Columns stay nullable until M9.
ALTER TABLE public.categories
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.menu_items
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.items
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.variations
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.addon_items
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.attributes
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.offers
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_categories_restaurant_display
  ON public.categories (restaurant_id, display_order);
CREATE INDEX IF NOT EXISTS idx_menu_items_restaurant_available
  ON public.menu_items (restaurant_id, is_available);
CREATE INDEX IF NOT EXISTS idx_items_restaurant_sort
  ON public.items (restaurant_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_variations_restaurant
  ON public.variations (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_addon_items_restaurant
  ON public.addon_items (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_addon_groups_restaurant
  ON public.addon_groups (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_attributes_restaurant
  ON public.attributes (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_taxes_restaurant
  ON public.taxes (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_offers_restaurant
  ON public.offers (restaurant_id);

-- POST /resto-b sweep (REPORT §B2): relink legacy single-restaurant rows only when
-- the database unambiguously contains exactly one restaurant. No-op on a fresh DB.
DO $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT id INTO v_tenant FROM public.restaurants;
  IF v_tenant IS NOT NULL AND (SELECT count(*) FROM public.restaurants) = 1 THEN
    UPDATE public.categories SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.menu_items SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.items SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.variations SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.addon_items SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.addon_groups SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.attributes SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.taxes SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.offers SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
  END IF;
END $$;

-- Offers: one active offer per type PER TENANT (was global). The out-of-band
-- index (offers_restaurant_type_active_key) already enforces this on the live
-- project; only create the canonical index when that one is absent so a DB
-- never carries two identical unique indexes.
DROP INDEX IF EXISTS public.offers_one_active_per_type_key;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_indexes
    WHERE schemaname = 'public' AND indexname = 'offers_restaurant_type_active_key'
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS offers_one_active_per_type_per_tenant
      ON public.offers (restaurant_id, type)
      WHERE active;
  END IF;
END $$;
