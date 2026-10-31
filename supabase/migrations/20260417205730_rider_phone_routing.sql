-- Migration: Finalize Rider Routing Schema
-- Purpose: Support phone-based dispatching and navigation links

-- HUNT-021 ordering guard: batches table is created/extended in
-- 20260910000000_batch_trips.sql which sorts AFTER this file. On an empty DB
-- this migration would fail with "relation public.batches does not exist".
-- Create a minimal stub so the subsequent ALTERs are replay-safe. Later
-- migrations add remaining columns idempotently. The stub also carries
-- `status` (default 'pending'): this file's own ALTER COLUMN ... SET DEFAULT
-- and 20260910000000 (which assumes status exists) both need it from the start.
CREATE TABLE IF NOT EXISTS public.batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TIMESTAMPTZ DEFAULT now() NOT NULL
);

-- Add rider_phone to batches if it doesn't exist
ALTER TABLE public.batches ADD COLUMN IF NOT EXISTS rider_phone TEXT;

-- Remove legacy rider_name column
ALTER TABLE public.batches DROP COLUMN IF EXISTS rider_name;

-- Ensure status has a default
ALTER TABLE public.batches ALTER COLUMN status SET DEFAULT 'pending';

-- Add tracking_url explicitly if missing
ALTER TABLE public.batches ADD COLUMN IF NOT EXISTS tracking_url TEXT;
