-- BUG-039 (follow-up): remove the residual anonymous read paths left after
-- 20260919000001_orders_tracking_security_invoker.sql.
--
-- Verified live (2026-09-18): anon could still read orders_broadcast
-- (customer_name + full delivery_address) and riders_tracking (live rider GPS),
-- and held full table ACLs on the PII/operational base tables. RLS already
-- returned zero rows from the base tables, so those grants were latent, not
-- live — revoking them is defence in depth.
--
-- No production reader or realtime subscriber uses any of these objects:
--   * grep of src/** (non-test) for orders_tracking|orders_broadcast|riders_tracking -> no hits
--   * src/tests/unit/ui/realtimeGates.test.ts asserts no .channel() targets them
-- Server Actions reach the base tables via the service-role client, which keeps
-- full access. Applying this migration is the last word on anon reads.
REVOKE SELECT ON public.orders_broadcast FROM anon;
REVOKE SELECT ON public.riders_tracking FROM anon;

REVOKE ALL ON public.orders FROM anon, authenticated;
REVOKE ALL ON public.riders FROM anon, authenticated;
REVOKE ALL ON public.rider_locations FROM anon, authenticated;
REVOKE ALL ON public.batches FROM anon, authenticated;

GRANT ALL ON public.orders TO service_role;
GRANT ALL ON public.riders TO service_role;
GRANT ALL ON public.rider_locations TO service_role;
GRANT ALL ON public.batches TO service_role;
