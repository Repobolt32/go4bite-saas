-- BUG-12: Allow anon role to SELECT orders and riders for Realtime subscriptions.
-- The anon client is used for:
--   1. Customer tracking pages (OrderTracker subscribes to order and rider updates)
--   2. Owner dashboard (listens for new orders)
--   3. Rider broadcast (listens for unassigned orders)
--
-- Security model: All mutations go through Server Actions (using service_role admin client).
-- The anon role only needs SELECT for realtime change feeds.

-- Idempotency guards: policies may already exist on live (applied out-of-band).
-- (Superseded by 20260906000000_fix_anon_rls_policies.sql / consolidated lockdown,
-- which drop these again in favor of narrow views.)
DROP POLICY IF EXISTS "Anon read orders for realtime" ON public.orders;
CREATE POLICY "Anon read orders for realtime"
  ON public.orders FOR SELECT
  USING (auth.role() = 'anon');

DROP POLICY IF EXISTS "Anon read riders for tracking" ON public.riders;
CREATE POLICY "Anon read riders for tracking"
  ON public.riders FOR SELECT
  USING (auth.role() = 'anon');
