-- Minimum rating count before a dish average is shown to customers (Spec Part A).
ALTER TABLE public.app_settings
  ADD COLUMN IF NOT EXISTS rating_display_threshold INTEGER NOT NULL DEFAULT 3;
