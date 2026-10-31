-- HUNT-011 / HUNT-018: re-revoke purge_old_rider_locations.
--
-- 20260913000000's revoke loop named purge_old_rider_locations, but it ran
-- BEFORE the function was created (20260917020000_wave_g_retention.sql:4),
-- so the loop had no target and the default PUBLIC EXECUTE grant survived.
-- Live proacl: {=X/postgres, postgres=X/postgres, anon=X/postgres,
-- authenticated=X/postgres, service_role=X/postgres} — anon/authenticated
-- EXECUTE true while the other 6 RPCs are locked to postgres/service_role.
--
-- This migration re-revokes explicitly (function now exists) and grants
-- service_role, which is the only in-repo caller path (pg_cron runs
-- privileged; app code never calls purge directly).
-- Idempotent: safe to re-run.

REVOKE ALL ON FUNCTION public.purge_old_rider_locations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_old_rider_locations() TO service_role;
