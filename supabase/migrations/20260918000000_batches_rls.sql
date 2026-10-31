-- Replay-safety fix: `batches` was created in 20260910000000_batch_trips.sql,
-- after the 20260909000000_consolidated_rls_lockdown.sql RLS section. That
-- lockdown only dropped the "Allow all access" policy and created the
-- service-role policy, but never enabled RLS on the table. On a fresh replay
-- of the migration history RLS stays off, leaving batches (order_ids,
-- rider_id, trip_distance_km) readable through the anon REST API.
--
-- This migration is additive and idempotent. No destructive statements.

ALTER TABLE public.batches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role manages batches" ON public.batches;
CREATE POLICY "Service role manages batches"
  ON public.batches FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- Leftover from 20260616000001_security_and_performance.sql: the policy was
-- never included in the lockdown drop list and survives with a JWT-phone
-- read path that contradicts the service-role-only model.
DROP POLICY IF EXISTS "Customers read own orders" ON public.orders;
