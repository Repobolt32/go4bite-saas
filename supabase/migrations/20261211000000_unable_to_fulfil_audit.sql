-- Migration: 20261211000000_unable_to_fulfil_audit.sql
-- S1-06: auditable post-accept Unable-to-Fulfil owner exit.
--
-- Additive and restaurant-neutral. The shared cancellation audit continues to
-- live in `cancelled_by` / `cancel_reason` / `cancellation_*`; these three
-- columns record the operator who declared the failure, why, and when.
-- No drops, no backfill, no NOT NULL enforcement.

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS utf_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS utf_by TEXT,
  ADD COLUMN IF NOT EXISTS utf_reason TEXT;
