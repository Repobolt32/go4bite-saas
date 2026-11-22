-- LEGACY (clone-per-restaurant) — DO NOT USE for the multi-tenant SaaS fork.
-- The SaaS fork provisions tenants through public.provision_tenant(...) and the
-- restaurants row (slug/status/timezone/currency); per-tenant data is not
-- per-clone env. This file is retained only for historical clone deployments.
-- Known stale for SaaS: it does not set restaurants.slug and still writes the
-- singleton app_settings/restaurant_settings rows that the tenant gates replace.
--
-- Resto per-clone config â€” RUN MANUALLY for each new restaurant clone.
-- This is NOT a migration (migrations must stay restaurant-neutral).
-- Replace every <PLACEHOLDER> then run as postgres / service_role in the
-- Supabase SQL editor of the clone's project.
--
-- 1. Restaurant coordinates (used by join_batch RPCs for distance guards).
--    Get these from Google Maps (right-click the shop -> coordinates).
INSERT INTO public.app_settings (id, resto_lat, resto_lng, updated_at)
VALUES ('1', <RESTO_LAT>, <RESTO_LNG>, now())
ON CONFLICT (id) DO UPDATE
SET resto_lat = EXCLUDED.resto_lat,
    resto_lng = EXCLUDED.resto_lng,
    updated_at = EXCLUDED.updated_at;

-- 2. Delivery toggle + radius for this clone.
UPDATE public.app_settings
SET delivery_enabled = true, max_delivery_radius = <RADIUS_KM>, updated_at = now()
WHERE id = 'global';

-- 3. Local restaurant row for this clone (restaurant_id must match NEXT_PUBLIC_RESTO_ID).
-- IMPORTANT: src/lib/license.ts reads from the CENTRAL license database (NEXT_PUBLIC_LICENSE_URL).
-- This insert establishes the local clone record for foreign-key consistency and local reference.
-- You MUST ALSO register this restaurant on the CENTRAL license DB (see docs/DEPLOY-CHECKLIST.md).
INSERT INTO public.restaurants (id, name, restaurant_id, active, plan_expiry)
VALUES (gen_random_uuid(), '<RESTO_NAME>', '<RESTO_ID>', true, '<PLAN_EXPIRY_YYYY-MM-DD>')
ON CONFLICT DO NOTHING;

-- 3b. Backfill orders.restaurant_id for this clone (tenant-scoped payments).
-- Migrations guard the backfill to single-restaurant databases; for clones,
-- stamp every existing order with this restaurant explicitly.
UPDATE public.orders o
SET restaurant_id = r.id
FROM public.restaurants r
WHERE r.restaurant_id = '<RESTO_ID>'
  AND o.restaurant_id IS NULL;

-- 4. Owner dashboard defaults for this clone.
-- online_status is retired from app code (spec D1); the canonical switch is app_settings.delivery_enabled above.
UPDATE public.restaurant_settings
SET online_status = true, prep_time_minutes = 20, auto_reject_minutes = 5
WHERE id = 1;

-- 5. Initial Menu Seed (Fresh Clones).
-- If running local dev / CLI, 'supabase db reset' automatically executes supabase/seed.sql.
-- For a hosted clone DB, paste and run supabase/seed.sql in the Supabase SQL editor
-- to populate starter generic categories and items without brand-specific data.

-- 6. Verify.
SELECT id, resto_lat, resto_lng FROM public.app_settings WHERE id = '1';
SELECT restaurant_id, name, active, plan_expiry FROM public.restaurants WHERE restaurant_id = '<RESTO_ID>';


-- Rider payout defaults (₹30 / ₹40 / ₹12 per km) are created by
-- 20261030000000_rider_payout_slabs.sql. Edit them per clone in
-- Admin → Settings → Rider payout, not here.
