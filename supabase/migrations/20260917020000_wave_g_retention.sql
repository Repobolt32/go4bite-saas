-- BUG-022: rider_locations has no retention policy — table grows unbounded.
-- Purge rows older than 30 days, scheduled daily via pg_cron (3:00 AM UTC).

CREATE OR REPLACE FUNCTION public.purge_old_rider_locations()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  purged integer;
BEGIN
  DELETE FROM public.rider_locations
  WHERE created_at < now() - interval '30 days';
  GET DIAGNOSTICS purged = ROW_COUNT;
  RETURN purged;
END;
$$;

SELECT cron.schedule(
  'purge-old-rider-locations',
  '0 3 * * *',
  'SELECT public.purge_old_rider_locations();'
);
