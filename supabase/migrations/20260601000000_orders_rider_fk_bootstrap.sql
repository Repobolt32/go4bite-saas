-- HUNT-021: on fresh DBs orders.rider_id carries no FK (the live DB received
-- orders_rider_id_fkey out-of-band), so 20260917010000_wave_g_db_integrity.sql's
-- non-guarded DROP CONSTRAINT fails a from-zero replay. Create it here,
-- idempotently and with the same RESTRICT semantics wave G declares.
-- Live-safe: orphan cleanup + DROP IF EXISTS before ADD.

UPDATE public.orders
SET rider_id = NULL
WHERE rider_id IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM public.riders r WHERE r.id = orders.rider_id);

ALTER TABLE public.orders
  DROP CONSTRAINT IF EXISTS orders_rider_id_fkey;

ALTER TABLE public.orders
  ADD CONSTRAINT orders_rider_id_fkey
  FOREIGN KEY (rider_id) REFERENCES public.riders(id)
  ON DELETE RESTRICT;
