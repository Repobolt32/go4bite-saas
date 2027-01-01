-- Ticket #205: per-tenant automatic-batching switch.
--
-- Additive and restaurant-neutral: the switch lives on the tenant's existing
-- restaurant_settings_v2 row (never the deployment-global app_settings row).
-- Existing rows and fresh databases inherit true, preserving ready-only
-- automatic batching. A missing restaurant_settings_v2 row is treated as
-- enabled (true) by the SQL readers in the acceptance RPC and cap trigger.
ALTER TABLE public.restaurant_settings_v2
  ADD COLUMN IF NOT EXISTS batching_enabled BOOLEAN NOT NULL DEFAULT true;
