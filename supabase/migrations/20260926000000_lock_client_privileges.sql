-- CS-01: order-mutating RPC must be service_role only.
-- Live proacl carried explicit anon/authenticated EXECUTE entries that a
-- PUBLIC-only REVOKE (20260921000001:32, 20260922000001:38) never removed.
REVOKE ALL ON FUNCTION public.auto_complete_stuck_orders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_complete_stuck_orders() TO service_role;

-- CS-02: tracking views are postgres-owned security-definer views with no
-- security_invoker; client roles must not read or write through them.
-- No production code reads these views (grep src/ non-test = 0 hits).
REVOKE ALL ON public.orders_broadcast FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.riders_tracking FROM PUBLIC, anon, authenticated;
