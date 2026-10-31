-- Spec 2026-10-02-five-minute-onboarding D1: app_settings.delivery_enabled is the
-- single canonical on/off switch. One-time sync so any restaurant that had
-- turned OFF via restaurant_settings.online_status stays off across the deploy.
UPDATE public.app_settings a
SET delivery_enabled = false, updated_at = now()
FROM public.restaurant_settings r
WHERE r.id = 1
  AND r.online_status = false
  AND a.id = 'global';
