-- Tracking pipeline fix (docs/DELIVERY-TRACKING-DIAGNOSIS-2026-10-15.md):
--   Layer 2: single atomic writer RPC stamping rider presence + dot history + active-order trip fields.
--   Layer 3: per-order road route storage (encoded polyline, fetched once at trip start).
--   Layer 4: deliberate read-only anon window on rider_locations + realtime publication entry.
--   Retention: rider_locations purge shortened 30 days -> 48 hours.

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS route_polyline TEXT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS route_fetched_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.record_rider_location(
  p_rider_id UUID,
  p_lat DOUBLE PRECISION,
  p_lng DOUBLE PRECISION,
  p_order_stamps JSONB DEFAULT '[]'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  stamp JSONB;
  updated integer;
BEGIN
  UPDATE public.riders
     SET current_location = jsonb_build_object('lat', p_lat, 'lng', p_lng)
   WHERE id = p_rider_id;
  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated = 0 THEN
    RAISE EXCEPTION 'Rider not found: %', p_rider_id;
  END IF;

  INSERT INTO public.rider_locations (rider_id, lat, lng, location)
  VALUES (p_rider_id, p_lat, p_lng, jsonb_build_object('lat', p_lat, 'lng', p_lng));

  FOR stamp IN SELECT value FROM jsonb_array_elements(p_order_stamps)
  LOOP
    UPDATE public.orders
       SET latest_lat = p_lat,
           latest_lng = p_lng,
           last_location_timestamp = now(),
           eta_minutes = COALESCE((stamp->>'eta_minutes')::integer, eta_minutes),
           eta_last_updated = now()
     WHERE id = (stamp->>'order_id')::uuid
       AND rider_id = p_rider_id
       AND order_status = 'out_for_delivery';
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.record_rider_location(UUID, DOUBLE PRECISION, DOUBLE PRECISION, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_rider_location(UUID, DOUBLE PRECISION, DOUBLE PRECISION, JSONB) TO service_role;

-- Layer 4: read-only anonymous window on rider_locations for the customer tracking
-- page (Supabase realtime recipe). Read-only: no INSERT/UPDATE/DELETE for anon.
GRANT SELECT ON public.rider_locations TO anon;

DROP POLICY IF EXISTS "Anon read rider_locations" ON public.rider_locations;
CREATE POLICY "Anon read rider_locations"
  ON public.rider_locations
  FOR SELECT
  TO anon
  USING (true);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = 'rider_locations'
     )
  THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.rider_locations;
  END IF;
END;
$$;

-- Retention: 24-48h window (Layer 2 / doc §5.6). Replaces the 30-day purge.
CREATE OR REPLACE FUNCTION public.purge_old_rider_locations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  purged integer;
BEGIN
  DELETE FROM public.rider_locations WHERE created_at < now() - interval '48 hours';
  GET DIAGNOSTICS purged = ROW_COUNT;
  RETURN purged;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_old_rider_locations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_old_rider_locations() TO service_role;
