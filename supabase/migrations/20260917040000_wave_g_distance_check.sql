-- BUG-020 (wave G addendum): distance_km was missed in 20260917010000.
-- Rule: quantity columns must be non-negative. NULL stays valid (legacy rows
-- with unknown distance are handled at accept-time per BUG-031, not here).
-- Pre-probe (2026-09-12): zero rows with distance_km < 0.
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_distance_km_check;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_distance_km_check CHECK (distance_km >= 0);
