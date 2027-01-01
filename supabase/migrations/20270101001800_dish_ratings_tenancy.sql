-- Migration: 20270101001800_dish_ratings_tenancy.sql
-- #223: tenant ownership for dish_ratings + one average-only stats RPC.
--
-- Additive and restaurant-neutral: no seeds, no brand data, no drops or
-- renames. Every rating row belongs to one restaurant. The stats RPC is the
-- single aggregate path for both the owner breakdown and the customer summary,
-- so no caller scans dish_ratings globally or reads raw comments.

-- 1. Direct tenant ownership (nullable until backfilled; new writes always
--    carry the tenant through tenantDb).
ALTER TABLE public.dish_ratings
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;

-- 2. Backfill from the parent order first (authoritative), then fall back to
--    the dish's tenant for legacy rows whose order has no restaurant. Rows
--    with no unambiguous tenant stay NULL rather than guessing.
UPDATE public.dish_ratings dr
SET restaurant_id = o.restaurant_id
FROM public.orders o
WHERE dr.order_id = o.id
  AND dr.restaurant_id IS NULL
  AND o.restaurant_id IS NOT NULL;

UPDATE public.dish_ratings dr
SET restaurant_id = mi.restaurant_id
FROM public.menu_items mi
WHERE dr.menu_item_id = mi.id
  AND dr.restaurant_id IS NULL
  AND mi.restaurant_id IS NOT NULL;

-- 3. Composite index for tenant-scoped per-dish aggregates (newest-first
--    created_at keeps future time-window queries covered too).
CREATE INDEX IF NOT EXISTS idx_dish_ratings_restaurant_menu_created
  ON public.dish_ratings(restaurant_id, menu_item_id, created_at DESC);

-- 4. Single average-only aggregate RPC. SECURITY INVOKER: callers run through
--    tenantDb as service_role (which already bypasses RLS), so definer rights
--    are unnecessary. Returns only menu_item_id, average and rating_count —
--    no comments, trend, or distribution. The display threshold is applied in
--    SQL via HAVING, clamped to the app's 1..50 range.
CREATE OR REPLACE FUNCTION public.get_dish_rating_stats(
  p_restaurant_id UUID,
  p_min_count INTEGER
)
RETURNS TABLE(menu_item_id UUID, average NUMERIC, rating_count INTEGER)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  SELECT
    dr.menu_item_id,
    ROUND(AVG(dr.rating)::numeric, 1) AS average,
    COUNT(*)::integer AS rating_count
  FROM public.dish_ratings dr
  WHERE dr.restaurant_id = p_restaurant_id
    AND dr.menu_item_id IS NOT NULL
  GROUP BY dr.menu_item_id
  HAVING COUNT(*) >= LEAST(GREATEST(COALESCE(p_min_count, 3), 1), 50)
$$;

REVOKE ALL ON FUNCTION public.get_dish_rating_stats(UUID, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_dish_rating_stats(UUID, INTEGER)
  TO service_role;
