-- R-4/R-5/R-8: penalized handbacks, force-close evidence, rider penalty counter.
-- Restaurant-neutral. Additive only; the status CHECK constraint is unchanged.

ALTER TABLE public.order_returns
  ADD COLUMN IF NOT EXISTS penalty_amount   NUMERIC(10,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS penalty_reason   TEXT,
  ADD COLUMN IF NOT EXISTS force_close_reason TEXT,
  ADD COLUMN IF NOT EXISTS evidence_url     TEXT;

ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS penalty_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_order_returns_rider_penalty
  ON public.order_returns(rider_id)
  WHERE penalty_amount > 0 OR status = 'force_closed';

-- R-6: keep the SLA sweep's force-closes distinguishable from rider-hostile
-- owner force-closes by stamping a system reason on both reason columns.
CREATE OR REPLACE FUNCTION public.force_close_stale_returns(p_timeout_minutes INTEGER DEFAULT 20)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_count INTEGER;
  v_reason CONSTANT TEXT := 'System force-close: handback not confirmed within timeout';
BEGIN
  UPDATE public.order_returns
  SET status = 'force_closed',
      force_closed_at = now(),
      confirmed_by = COALESCE(confirmed_by, 'system_force_close'),
      confirmed_at = COALESCE(confirmed_at, now()),
      force_close_reason = COALESCE(force_close_reason, v_reason),
      notes = COALESCE(notes, v_reason)
  WHERE status = 'pending'
    AND created_at < now() - (COALESCE(p_timeout_minutes, 20) || ' minutes')::INTERVAL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.force_close_stale_returns(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.force_close_stale_returns(INTEGER) TO service_role;
