-- BUG-019 (wave G): pin search_path on every SECURITY DEFINER function that was
-- created without an explicit pin. Without a pinned search_path, a malicious
-- caller can shadow objects via schema placement / search_path manipulation.
-- Audit 2026-09-12: these 4 functions had proconfig IS NULL. join_batch and
-- join_batch_held_pair were already pinned (migration 20260914000000).
-- NOTE: the function auto_cancel_unpaid_online_orders referenced in the
-- BUG-019 audit does not exist anywhere (live DB or migrations); entry text
-- was stale. Only the 4 functions below need pinning.

ALTER FUNCTION public.auto_reject_expired_orders()
  SET search_path = public;

ALTER FUNCTION public.create_order_with_items(jsonb, jsonb)
  SET search_path = public;

ALTER FUNCTION public.deliver_order(uuid, uuid, numeric)
  SET search_path = public;

ALTER FUNCTION public.increment_rider_settlement(uuid, numeric)
  SET search_path = public;
