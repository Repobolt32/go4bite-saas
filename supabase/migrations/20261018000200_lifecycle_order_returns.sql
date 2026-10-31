-- Part C: cancelled-after-pickup return flow. A dispatched order that the owner
-- cancels needs the rider to bring the food back; this table tracks that
-- handback and the extra leg pay. Restaurant-neutral.

CREATE TABLE IF NOT EXISTS public.order_returns (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id           UUID NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
  rider_id           UUID NOT NULL REFERENCES public.riders(id) ON DELETE RESTRICT,
  batch_id           UUID,
  status             TEXT NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending','returned','force_closed')),
  return_leg_earning NUMERIC(10,2) NOT NULL DEFAULT 0,
  restaurant_id      UUID,
  confirmed_by       TEXT,
  confirmed_at       TIMESTAMPTZ,
  force_closed_at    TIMESTAMPTZ,
  notes              TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_order_returns_rider_status
  ON public.order_returns(rider_id, status);
CREATE INDEX IF NOT EXISTS idx_order_returns_status_created
  ON public.order_returns(status, created_at);

ALTER TABLE public.order_returns ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Service role manages order returns" ON public.order_returns;
CREATE POLICY "Service role manages order returns"
  ON public.order_returns FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');
REVOKE ALL ON public.order_returns FROM PUBLIC, anon, authenticated;

-- Safety net: force-close handbacks the rider never completed so a stalled
-- return can never block the rider's offers forever.
CREATE OR REPLACE FUNCTION public.force_close_stale_returns(p_timeout_minutes INTEGER DEFAULT 20)
RETURNS INTEGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_count INTEGER;
BEGIN
  UPDATE public.order_returns
  SET status = 'force_closed',
      force_closed_at = now(),
      confirmed_by = COALESCE(confirmed_by, 'system_force_close'),
      confirmed_at = COALESCE(confirmed_at, now())
  WHERE status = 'pending'
    AND created_at < now() - (COALESCE(p_timeout_minutes, 20) || ' minutes')::INTERVAL;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.force_close_stale_returns(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.force_close_stale_returns(INTEGER) TO service_role;
