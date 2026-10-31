-- P1: rider GPS history/stream must never be readable by the public anon key.
-- The 20261015120000_tracking_pipeline migration opened a deliberate read-only
-- anon window for realtime dots. Customer tracking now uses the rate-limited
-- server action poll (getOrderTrackingData), so the anon grant, policy and
-- realtime publication entry are removed.

REVOKE ALL ON TABLE public.rider_locations FROM anon, authenticated;

DROP POLICY IF EXISTS "Anon read rider_locations" ON public.rider_locations;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime'
       AND schemaname = 'public'
       AND tablename = 'rider_locations'
  ) THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.rider_locations;
  END IF;
END;
$$;
