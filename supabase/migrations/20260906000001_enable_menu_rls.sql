-- FIX-2: Enable RLS on all tables that have no row-level security.
-- Safe: SELECT policies on menu tables use USING(true) so customer-facing
-- menu page (anon client) continues to work. All mutations require service_role.
-- Idempotency guards: some policies may already exist on live (applied out-of-band).

-- menu_items
ALTER TABLE public.menu_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read menu_items" ON public.menu_items;
CREATE POLICY "Public can read menu_items"
  ON public.menu_items FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Service role manages menu_items" ON public.menu_items;
CREATE POLICY "Service role manages menu_items"
  ON public.menu_items FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

-- categories
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read categories" ON public.categories;
CREATE POLICY "Public can read categories"
  ON public.categories FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Service role manages categories" ON public.categories;
CREATE POLICY "Service role manages categories"
  ON public.categories FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

-- addon_groups
ALTER TABLE public.addon_groups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read addon_groups" ON public.addon_groups;
CREATE POLICY "Public can read addon_groups"
  ON public.addon_groups FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Service role manages addon_groups" ON public.addon_groups;
CREATE POLICY "Service role manages addon_groups"
  ON public.addon_groups FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

-- addon_items
ALTER TABLE public.addon_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read addon_items" ON public.addon_items;
CREATE POLICY "Public can read addon_items"
  ON public.addon_items FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Service role manages addon_items" ON public.addon_items;
CREATE POLICY "Service role manages addon_items"
  ON public.addon_items FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

-- order_items — fully locked
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role manages order_items" ON public.order_items;
CREATE POLICY "Service role manages order_items"
  ON public.order_items FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

-- customers — PII, fully locked
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role manages customers" ON public.customers;
CREATE POLICY "Service role manages customers"
  ON public.customers FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

-- payments — financial, fully locked
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role manages payments" ON public.payments;
CREATE POLICY "Service role manages payments"
  ON public.payments FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

-- app_settings — SELECT open (menu page checks restaurant online status via anon)
ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read app_settings" ON public.app_settings;
CREATE POLICY "Public can read app_settings"
  ON public.app_settings FOR SELECT
  USING (true);

DROP POLICY IF EXISTS "Service role manages app_settings" ON public.app_settings;
CREATE POLICY "Service role manages app_settings"
  ON public.app_settings FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');
