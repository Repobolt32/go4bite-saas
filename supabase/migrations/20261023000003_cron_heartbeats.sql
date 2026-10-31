-- P20: operational heartbeat for externally-scheduled money crons.
-- Vercel cron invokes the routes; each run records liveness here so an
-- operator can detect a silently disabled scheduler without reading logs.
CREATE TABLE IF NOT EXISTS public.cron_heartbeats (
  name text PRIMARY KEY,
  last_run_at timestamptz NOT NULL DEFAULT now(),
  last_status text NOT NULL CHECK (last_status IN ('ok', 'skipped', 'error')),
  last_detail text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.cron_heartbeats ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.cron_heartbeats FROM anon, authenticated;
GRANT ALL ON TABLE public.cron_heartbeats TO service_role;
