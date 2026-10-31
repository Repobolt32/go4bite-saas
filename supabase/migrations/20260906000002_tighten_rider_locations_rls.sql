-- FIX-3: Tighten rider_locations RLS.
-- Old open policies allow any anon to INSERT fake GPS or read full history.
-- Nothing in the customer-facing app reads this table directly.
-- Live location comes from riders.current_location, not this table.

DROP POLICY IF EXISTS "Allow insertion for locations" ON public.rider_locations;
DROP POLICY IF EXISTS "Allow read for locations" ON public.rider_locations;
-- Idempotency guards: new policies may already exist on live (applied out-of-band).
DROP POLICY IF EXISTS "Service role insert rider_locations" ON public.rider_locations;
DROP POLICY IF EXISTS "Service role read rider_locations" ON public.rider_locations;

CREATE POLICY "Service role insert rider_locations"
  ON public.rider_locations FOR INSERT
  WITH CHECK (auth.role() = 'service_role');

CREATE POLICY "Service role read rider_locations"
  ON public.rider_locations FOR SELECT
  USING (auth.role() = 'service_role');
