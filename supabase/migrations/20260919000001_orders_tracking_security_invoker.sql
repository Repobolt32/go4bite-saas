-- BUG-039: Harden orders_tracking view — enforce RLS via security_invoker and revoke anon SELECT.
ALTER VIEW public.orders_tracking SET (security_invoker = true);
REVOKE SELECT ON public.orders_tracking FROM anon;
