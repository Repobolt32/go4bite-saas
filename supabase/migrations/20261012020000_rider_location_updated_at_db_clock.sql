-- BUG-064 follow-up IB2: the database owns rider-location freshness.
--
-- Writers previously stamped riders.location_updated_at with the *app* server's
-- clock (`new Date()`), and the tracking reader stamped `serverNow` from the app
-- clock too. Under multiple instances / clock skew a writer's timestamp could be
-- ahead of the reader's, making the computed age negative and silently hiding a
-- genuinely dead rider ("fresh" badge).
--
-- Fix: stamp location_updated_at from the DB clock on every current_location
-- change (BEFORE UPDATE), so ALL writers — including ones that don't set the
-- column (e.g. startOrderRide) — stay atomic and consistent. Expose db_now() so
-- the reader anchors its serverNow to the exact same clock.
--
-- UPDATE-only (not INSERT) deliberately: existing verification/fixtures seed an
-- explicit location_updated_at on INSERT and assert it round-trips.

CREATE OR REPLACE FUNCTION public.set_rider_location_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.current_location IS DISTINCT FROM OLD.current_location THEN
    NEW.location_updated_at := now();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_rider_location_updated_at() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_rider_location_updated_at ON public.riders;
CREATE TRIGGER trg_rider_location_updated_at
  BEFORE UPDATE ON public.riders
  FOR EACH ROW
  EXECUTE FUNCTION public.set_rider_location_updated_at();

-- Reader clock source. STABLE + SECURITY DEFINER so any caller (service role or
-- authenticated) reads the DB clock, not its own.
CREATE OR REPLACE FUNCTION public.db_now()
RETURNS TIMESTAMP WITH TIME ZONE
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$ SELECT now(); $$;

GRANT EXECUTE ON FUNCTION public.db_now() TO anon, authenticated, service_role;
