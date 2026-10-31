-- Revoke anon/authenticated EXECUTE on SECURITY DEFINER RPCs.
--
-- Proven world-executable on live (2026-09) by
-- src/tests/integration/rls/rpc-lockdown.test.ts, which called each as anon:
--   increment_rider_settlement  -> inflated total_settled 0 -> 1
--   deliver_order               -> flipped out_for_delivery -> delivered
--   create_order_with_items     -> created a live order (UUID returned)
--   join_batch                  -> reached the function body (RAISE executed),
--                                  i.e. the 20260911 REVOKE never landed live
-- join_batch_held_pair was already revoked live; re-asserted here.
-- auto_reject_expired_orders (no-arg cron sweep) included for hygiene:
-- nothing client-side may trigger the sweep early.
--
-- App impact: none. Every in-repo caller uses supabaseAdmin (service_role):
-- ownerActions (join_batch x2), settlementActions (increment),
-- orderActions (create_order_with_items), riderActions (deliver_order).
-- pg_cron/trigger paths run as privileged roles, unaffected by this REVOKE.
--
-- Idempotent: loops pg_proc by name, so signature drift can't break it.
--
-- PITFALL (learned live): REVOKE ... FROM anon, authenticated is NOT enough.
-- Default function privileges grant EXECUTE to PUBLIC (=X in proacl), and
-- anon/authenticated inherit via PUBLIC. The earlier per-function REVOKEs
-- (20260910/11/12) used that form — which is exactly why join_batch stayed
-- executable. The revoke must target PUBLIC. Explicit grants (service_role)
-- and ownership (postgres) are unaffected by revoking PUBLIC.

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT oid FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND proname IN (
        'join_batch',
        'join_batch_held_pair',
        'deliver_order',
        'increment_rider_settlement',
        'create_order_with_items',
        'auto_reject_expired_orders',
        'purge_old_rider_locations'
      )
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.oid::regprocedure);
  END LOOP;
END;
$$;
