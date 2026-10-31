-- BUG-064 follow-up IB1: atomic position + timestamp on riders table.
-- Eliminates dual-source read and history-insert dependency for freshness.
ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS location_updated_at TIMESTAMP WITH TIME ZONE;
