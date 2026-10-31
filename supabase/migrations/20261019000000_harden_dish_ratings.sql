-- Harden dish ratings.
-- 1. Bound the public rating display threshold at the DB level (server also
--    validates 1..50; this closes the psql / service-role bypass).
-- 2. Deleted-dish rows share a NULL menu_item_id, which the composite unique
--    index does not dedupe. Forbid more than one deleted-dish row per order.
-- 3. Lock the table down to the service role. dish_ratings was created after
--    the broad ALTER DEFAULT PRIVILEGES grant, so it silently inherited
--    anon/authenticated SELECT; revoke it explicitly.
-- Restaurant-neutral: no seeds, no brand data.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_app_settings_rating_threshold'
  ) THEN
    ALTER TABLE public.app_settings
      ADD CONSTRAINT chk_app_settings_rating_threshold
      CHECK (rating_display_threshold BETWEEN 1 AND 50);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_dish_ratings_order_deleted
  ON public.dish_ratings(order_id) WHERE menu_item_id IS NULL;

REVOKE ALL ON public.dish_ratings FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.dish_ratings TO service_role;
