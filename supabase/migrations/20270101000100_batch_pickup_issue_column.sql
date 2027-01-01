-- #203: pickup-issue recovery marker.
--
-- Additive, restaurant-neutral column. Set when a rider reports a ready,
-- uncollected parcel cannot be collected; cleared when the owner reconfirms
-- readiness (Food Is Ready). Suppresses offers while set.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS pickup_issue_at TIMESTAMPTZ;

COMMENT ON COLUMN public.orders.pickup_issue_at IS
  'Set when a rider reports a ready, uncollected parcel cannot be collected; cleared when the owner reconfirms readiness (Food Is Ready). Suppresses offers while set.';
