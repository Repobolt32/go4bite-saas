-- BUG-064: the customer tracker polls the newest rider fix every 10s per
-- viewer. The existing idx_rider_locations_rider_id forces a per-rider scan
-- plus a created_at sort; this composite index makes the lookup index-only.
CREATE INDEX IF NOT EXISTS idx_rider_locations_rider_created
  ON public.rider_locations (rider_id, created_at DESC);
