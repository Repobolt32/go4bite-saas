-- Workstream C (P-8): audited owner delivery override. Only effective when the
-- standard rider path is impossible (rider at door, GPS stale). The earning is
-- settled by the SAME deliver_order RPC the rider path uses, so credits move
-- exactly once; these columns are the audit stamp, never the money.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS delivery_override_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS delivery_override_reason TEXT,
  ADD COLUMN IF NOT EXISTS delivery_override_by TEXT;

COMMENT ON COLUMN public.orders.delivery_override_at IS 'Set when the owner (not the rider app) settled this delivery via the override path';
COMMENT ON COLUMN public.orders.delivery_override_reason IS 'Free-text justification, min 3 chars, captured in the override prompt';
COMMENT ON COLUMN public.orders.delivery_override_by IS 'Admin session marker at override time';
