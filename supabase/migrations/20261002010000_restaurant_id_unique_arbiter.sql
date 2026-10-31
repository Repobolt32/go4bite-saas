-- Postgres cannot use a PARTIAL unique index as the arbiter for
--   INSERT ... ON CONFLICT (restaurant_id) DO UPDATE
-- (inference requires the index predicate to be implied by the statement's WHERE).
-- The license upsert in provisionRestaurant therefore always failed with:
--   "there is no unique or exclusion constraint matching the ON CONFLICT specification"
-- A non-partial UNIQUE index keeps the same semantics: NULLs stay non-unique
-- (Postgres treats NULLs as distinct), non-NULL slugs stay unique.
DROP INDEX IF EXISTS public.idx_restaurants_restaurant_id;
CREATE UNIQUE INDEX IF NOT EXISTS idx_restaurants_restaurant_id ON public.restaurants(restaurant_id);
