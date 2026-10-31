-- FIX-1: Drop blanket anon policies on orders + riders. Replace with narrow views.
-- Fix broken restaurant_settings UPDATE policy.
--
-- Three views are created:
--   orders_tracking  — for customer /track page (no PII)
--   orders_broadcast — for rider OrderBroadcast (needs address + distance but NOT phone/payment)
--   riders_tracking  — for rider map (location only)

-- ── 1. Drop the August blanket policies ─────────────────────────────────────
DROP POLICY IF EXISTS "Anon read orders for realtime" ON public.orders;
DROP POLICY IF EXISTS "Anon read riders for tracking" ON public.riders;

-- ── 2. orders_tracking — customer tracking page ─────────────────────────────
-- Exposes only non-PII status columns. Used by OrderTracker.tsx and track page.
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

-- ── 3. orders_broadcast — rider order broadcast ─────────────────────────────
-- Rider app shows delivery address + earnings in the broadcast card.
-- customer_phone is intentionally excluded — rider does not need it at broadcast stage.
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

-- ── 4. riders_tracking — rider location for customer map ────────────────────
CREATE OR REPLACE VIEW public.riders_tracking AS
  SELECT
    id,
    current_location,
    is_active
  FROM public.riders;

GRANT SELECT ON public.riders_tracking TO anon;

-- ── 5. Fix restaurant_settings UPDATE policy ─────────────────────────────────
-- Old policy: USING(true) — no role check at all.
-- New policy: enforces auth.role() = 'service_role'.
DROP POLICY IF EXISTS "Service role can update settings" ON public.restaurant_settings;

CREATE POLICY "Service role can update settings"
  ON public.restaurant_settings FOR UPDATE
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');
