-- Gap 2: persisted rider offer rejections with cooldown
CREATE TABLE IF NOT EXISTS public.rider_offer_rejections (
  rider_id UUID NOT NULL REFERENCES public.riders(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  rejected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (rider_id, order_id)
);
ALTER TABLE public.rider_offer_rejections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rider_offer_rejections FROM anon, authenticated;
CREATE INDEX IF NOT EXISTS idx_rider_offer_rejections_rejected_at ON public.rider_offer_rejections (rejected_at);
