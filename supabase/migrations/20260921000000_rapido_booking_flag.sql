-- Rapido booking isolation: persisted intent flag on orders.
-- NULL = in rider pool; NOT NULL = reserved for Rapido dispatch.
-- No status change on booking — undo is just clearing the flag.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS rapido_booked_at TIMESTAMPTZ DEFAULT NULL;

COMMENT ON COLUMN public.orders.rapido_booked_at IS
  'Set by bookForRapido server action when owner reserves this order for Rapido. '
  'NULL means the order is in the normal rider offer pool. '
  'Cleared by unbookRapido (only allowed before out_for_delivery).';

-- DB backstop: reject any rider_id assignment while rapido_booked_at is set.
-- Mirrors the existing reject_offline_batch_assign trigger pattern.
CREATE OR REPLACE FUNCTION public.reject_rapido_rider_assign()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Only fire when rider_id is being SET (not cleared) AND rapido flag is present.
  IF NEW.rider_id IS NOT NULL
     AND (OLD.rider_id IS NULL OR OLD.rider_id <> NEW.rider_id)
     AND NEW.rapido_booked_at IS NOT NULL THEN
    RAISE EXCEPTION
      'rider assignment rejected: order % is booked for Rapido', NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_reject_rapido_rider_assign ON public.orders;
CREATE TRIGGER trg_reject_rapido_rider_assign
  BEFORE UPDATE OF rider_id ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.reject_rapido_rider_assign();
