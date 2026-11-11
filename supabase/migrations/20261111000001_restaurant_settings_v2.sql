-- M2: per-tenant settings. The singleton restaurant_settings (id=1) stays untouched
-- until M10 (approval-gated drop). RLS enabled with no policies = deny-by-default;
-- service_role bypasses RLS, anon/authenticated get nothing.
CREATE TABLE IF NOT EXISTS public.restaurant_settings_v2 (
  restaurant_id UUID PRIMARY KEY REFERENCES public.restaurants(id) ON DELETE CASCADE,
  delivery_enabled BOOLEAN NOT NULL DEFAULT true,
  max_delivery_radius NUMERIC NOT NULL DEFAULT 7,
  prep_time_minutes INTEGER NOT NULL DEFAULT 20,
  auto_reject_minutes INTEGER NOT NULL DEFAULT 5,
  min_order_amount NUMERIC NOT NULL DEFAULT 0,
  open_time TIME,
  close_time TIME,
  rating_display_threshold INTEGER NOT NULL DEFAULT 3,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.restaurant_settings_v2 ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.restaurant_settings_v2 FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.restaurant_settings_v2 TO service_role;

DROP TRIGGER IF EXISTS update_restaurant_settings_v2_updated_at ON public.restaurant_settings_v2;
CREATE TRIGGER update_restaurant_settings_v2_updated_at
  BEFORE UPDATE ON public.restaurant_settings_v2
  FOR EACH ROW
  EXECUTE FUNCTION public.update_updated_at_column();
