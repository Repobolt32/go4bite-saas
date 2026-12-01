-- Stable visual pickup code, minted at owner accept, closed at dispatch/cancel.
CREATE TABLE IF NOT EXISTS public.order_pickup_codes (
  order_id      UUID PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  restaurant_id UUID REFERENCES public.restaurants(id),
  code_hash     TEXT NOT NULL,
  code_enc      TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at     TIMESTAMPTZ,
  closed_reason TEXT CHECK (closed_reason IN ('dispatched','cancelled')),
  closed_by     TEXT
);

CREATE INDEX IF NOT EXISTS idx_order_pickup_codes_active
  ON public.order_pickup_codes (restaurant_id) WHERE closed_at IS NULL;

ALTER TABLE public.order_pickup_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.order_pickup_codes FROM PUBLIC, anon, authenticated;

-- Status + pickup proof + code close in one transaction (no partial/double dispatch).
CREATE OR REPLACE FUNCTION public.dispatch_pickup_order(
  p_order_ids UUID[], p_dispatched_by TEXT DEFAULT 'owner'
) RETURNS TABLE (order_id UUID, dispatched BOOLEAN)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  RETURN QUERY
  WITH upd AS (
    UPDATE public.orders o
       SET order_status = 'out_for_delivery',
           pickup_otp_verified_at = now(),
           rider_started_at = CASE WHEN o.rider_id IS NOT NULL
                                   THEN COALESCE(o.rider_started_at, now())
                                   ELSE o.rider_started_at END,
           manual_dispatch = true,
           manual_dispatch_note = 'Owner dispatch: visual pickup code confirmed'
     WHERE o.id = ANY(p_order_ids) AND o.order_status = 'ready'
    RETURNING o.id
  ), closed AS (
    UPDATE public.order_pickup_codes c
       SET closed_at = now(), closed_reason = 'dispatched', closed_by = p_dispatched_by
     WHERE c.order_id IN (SELECT id FROM upd) AND c.closed_at IS NULL
    RETURNING c.order_id
  )
  SELECT p.id, EXISTS (SELECT 1 FROM upd u WHERE u.id = p.id)
    FROM unnest(p_order_ids) AS p(id);
END; $$;

REVOKE ALL ON FUNCTION public.dispatch_pickup_order(UUID[], TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_pickup_order(UUID[], TEXT) TO service_role;
