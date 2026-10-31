-- Display-only billing settings for the printed bill (restaurant-neutral).
-- gst_rate parameterises the inclusive CGST/SGST split; bill_footer is the
-- per-restaurant footer line.
ALTER TABLE public.restaurant_profile
  ADD COLUMN IF NOT EXISTS gst_rate NUMERIC NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS bill_footer TEXT;
