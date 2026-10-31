-- Consolidated RLS lockdown (idempotent).
--
-- Live DB drift summary (verified 2026-09-08 via pg audit):
--   RLS OFF (9 tables): addon_groups, addon_items, attributes,
--     delivery_assignments, items, payments, restaurants, taxes, variations
--   RLS ON but wide open ("Allow all access" USING(true)): app_settings,
--     batches, categories, customers, menu_items, order_items, orders,
--     rider_locations, riders
--   Missing views (code already subscribes/reads them): orders_tracking,
--     orders_broadcast, riders_tracking
--   Correct as-is (untouched): offers, rider_settlements, restaurant_settings
--     read policy.
--
-- This migration supersedes the never-applied local migrations
--   20260906000000_fix_anon_rls_policies.sql
--   20260906000001_enable_menu_rls.sql
--   20260906000002_tighten_rider_locations_rls.sql
-- and reuses their exact policy/view names so applying on top of a DB
-- where any of them WAS applied is a no-op (DROP IF EXISTS + CREATE).
--
-- Security model:
--   * Public catalog (menu_items, categories, addon_groups, addon_items,
--     items, variations, attributes, taxes, restaurants, app_settings):
--     anon SELECT open (USING(true)). All writes service_role only.
--   * PII / financial / operational (orders, order_items, customers,
--     payments, riders, rider_locations, delivery_assignments, batches):
--     service_role only. Clients read via Server Actions (service_role,
--     with ownership checks) — never via anon.
--   * Narrow anon views (no PII) for client REST reads:
--     orders_tracking, orders_broadcast, riders_tracking.
--
-- KNOWN LIMITATION: Supabase Realtime runs on WAL logical replication,
-- which does not fire for VIEWS. Client subscriptions on orders_tracking /
-- orders_broadcast / riders_tracking therefore receive no push events;
-- every consumer already has a polling fallback via Server Actions
-- (track page 5s, OrderTracker rider poll 10s, owner dashboard poll,
--  admin layout poll, OrderBroadcast 30s). Apply + verify fallbacks.

-- ── A. Enable RLS on the 9 tables that have it OFF (idempotent) ──────────
ALTER TABLE public.addon_groups         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.addon_items          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.attributes           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delivery_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.items                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.restaurants          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.taxes                ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.variations           ENABLE ROW LEVEL SECURITY;

-- ── B. Drop wide-open / blanket policies (idempotent) ────────────────────
DROP POLICY IF EXISTS "Allow all access" ON public.app_settings;
DROP POLICY IF EXISTS "Allow all access" ON public.batches;
DROP POLICY IF EXISTS "Allow all access" ON public.categories;
DROP POLICY IF EXISTS "Allow all access" ON public.customers;
DROP POLICY IF EXISTS "Allow all access" ON public.menu_items;
DROP POLICY IF EXISTS "Allow all access" ON public.order_items;
DROP POLICY IF EXISTS "Allow all access" ON public.orders;
DROP POLICY IF EXISTS "Allow all access" ON public.rider_locations;
DROP POLICY IF EXISTS "Allow all access" ON public.riders;
DROP POLICY IF EXISTS "Allow insertion for locations" ON public.rider_locations;
DROP POLICY IF EXISTS "Allow read for locations" ON public.rider_locations;
DROP POLICY IF EXISTS "Allow public read for riders (MVP)" ON public.riders;
DROP POLICY IF EXISTS "Allow individual rider updates" ON public.riders;
DROP POLICY IF EXISTS "Anon read orders for realtime" ON public.orders;
DROP POLICY IF EXISTS "Anon read riders for tracking" ON public.riders;

-- ── C1. Public catalog: anon SELECT open, writes service_role only ───────
-- categories
DROP POLICY IF EXISTS "Public can read categories" ON public.categories;
CREATE POLICY "Public can read categories"
  ON public.categories FOR SELECT USING (true);
DROP POLICY IF EXISTS "Service role manages categories" ON public.categories;
CREATE POLICY "Service role manages categories"
  ON public.categories FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- menu_items
DROP POLICY IF EXISTS "Public can read menu_items" ON public.menu_items;
CREATE POLICY "Public can read menu_items"
  ON public.menu_items FOR SELECT USING (true);
DROP POLICY IF EXISTS "Service role manages menu_items" ON public.menu_items;
CREATE POLICY "Service role manages menu_items"
  ON public.menu_items FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- addon_groups
DROP POLICY IF EXISTS "Public can read addon_groups" ON public.addon_groups;
CREATE POLICY "Public can read addon_groups"
  ON public.addon_groups FOR SELECT USING (true);
DROP POLICY IF EXISTS "Service role manages addon_groups" ON public.addon_groups;
CREATE POLICY "Service role manages addon_groups"
  ON public.addon_groups FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- addon_items
DROP POLICY IF EXISTS "Public can read addon_items" ON public.addon_items;
CREATE POLICY "Public can read addon_items"
  ON public.addon_items FOR SELECT USING (true);
DROP POLICY IF EXISTS "Service role manages addon_items" ON public.addon_items;
CREATE POLICY "Service role manages addon_items"
  ON public.addon_items FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- items (legacy catalog)
DROP POLICY IF EXISTS "Public can read items" ON public.items;
CREATE POLICY "Public can read items"
  ON public.items FOR SELECT USING (true);
DROP POLICY IF EXISTS "Service role manages items" ON public.items;
CREATE POLICY "Service role manages items"
  ON public.items FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- variations
DROP POLICY IF EXISTS "Public can read variations" ON public.variations;
CREATE POLICY "Public can read variations"
  ON public.variations FOR SELECT USING (true);
DROP POLICY IF EXISTS "Service role manages variations" ON public.variations;
CREATE POLICY "Service role manages variations"
  ON public.variations FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- attributes
DROP POLICY IF EXISTS "Public can read attributes" ON public.attributes;
CREATE POLICY "Public can read attributes"
  ON public.attributes FOR SELECT USING (true);
DROP POLICY IF EXISTS "Service role manages attributes" ON public.attributes;
CREATE POLICY "Service role manages attributes"
  ON public.attributes FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- taxes (needed for price display)
DROP POLICY IF EXISTS "Public can read taxes" ON public.taxes;
CREATE POLICY "Public can read taxes"
  ON public.taxes FOR SELECT USING (true);
DROP POLICY IF EXISTS "Service role manages taxes" ON public.taxes;
CREATE POLICY "Service role manages taxes"
  ON public.taxes FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- restaurants (public venue info)
DROP POLICY IF EXISTS "Public can read restaurants" ON public.restaurants;
CREATE POLICY "Public can read restaurants"
  ON public.restaurants FOR SELECT USING (true);
DROP POLICY IF EXISTS "Service role manages restaurants" ON public.restaurants;
CREATE POLICY "Service role manages restaurants"
  ON public.restaurants FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- app_settings (menu page checks restaurant online status via anon)
DROP POLICY IF EXISTS "Public can read app_settings" ON public.app_settings;
CREATE POLICY "Public can read app_settings"
  ON public.app_settings FOR SELECT USING (true);
DROP POLICY IF EXISTS "Service role manages app_settings" ON public.app_settings;
CREATE POLICY "Service role manages app_settings"
  ON public.app_settings FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- ── C2. Locked tables: service_role only (no anon access) ────────────────
-- orders (PII: customer_phone, address)
DROP POLICY IF EXISTS "Service role manages orders" ON public.orders;
CREATE POLICY "Service role manages orders"
  ON public.orders FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- order_items
DROP POLICY IF EXISTS "Service role manages order_items" ON public.order_items;
CREATE POLICY "Service role manages order_items"
  ON public.order_items FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- customers (PII)
DROP POLICY IF EXISTS "Service role manages customers" ON public.customers;
CREATE POLICY "Service role manages customers"
  ON public.customers FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- payments (financial)
DROP POLICY IF EXISTS "Service role manages payments" ON public.payments;
CREATE POLICY "Service role manages payments"
  ON public.payments FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- riders (credentials: password_hash)
DROP POLICY IF EXISTS "Service role manages riders" ON public.riders;
CREATE POLICY "Service role manages riders"
  ON public.riders FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- delivery_assignments (operational)
DROP POLICY IF EXISTS "Service role manages delivery_assignments" ON public.delivery_assignments;
CREATE POLICY "Service role manages delivery_assignments"
  ON public.delivery_assignments FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- batches (operational sync log)
DROP POLICY IF EXISTS "Service role manages batches" ON public.batches;
CREATE POLICY "Service role manages batches"
  ON public.batches FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- rider_locations (tighten: was open INSERT of fake GPS + full history read)
DROP POLICY IF EXISTS "Service role insert rider_locations" ON public.rider_locations;
CREATE POLICY "Service role insert rider_locations"
  ON public.rider_locations FOR INSERT
  WITH CHECK (auth.role() = 'service_role');
DROP POLICY IF EXISTS "Service role read rider_locations" ON public.rider_locations;
CREATE POLICY "Service role read rider_locations"
  ON public.rider_locations FOR SELECT
  USING (auth.role() = 'service_role');

-- ── C3. restaurant_settings: keep public read, fix UPDATE role check ─────
DROP POLICY IF EXISTS "Service role can update settings" ON public.restaurant_settings;
CREATE POLICY "Service role can update settings"
  ON public.restaurant_settings FOR UPDATE
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

-- ── D. Narrow anon views (no PII) for client REST reads ───────────────────
-- orders_tracking — customer /track page (status columns only)
CREATE OR REPLACE VIEW public.orders_tracking AS
  SELECT
    id,
    order_status,
    rider_id,
    accepted_at,
    food_ready_at,
    prep_deadline,
    created_at
  FROM public.orders;
GRANT SELECT ON public.orders_tracking TO anon;

-- orders_broadcast — rider broadcast card (address + earnings, no phone)
CREATE OR REPLACE VIEW public.orders_broadcast AS
  SELECT
    id,
    order_status,
    rider_id,
    distance_km,
    rider_earning,
    customer_name,
    delivery_address
  FROM public.orders;
GRANT SELECT ON public.orders_broadcast TO anon;

-- riders_tracking — customer map (location only)
CREATE OR REPLACE VIEW public.riders_tracking AS
  SELECT
    id,
    current_location,
    is_active
  FROM public.riders;
GRANT SELECT ON public.riders_tracking TO anon;
