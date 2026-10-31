-- HUNT-007: the app layer rejects offline riders (riderActions.ts:257-265), but
-- the join_batch / join_batch_held_pair RPCs (SECURITY DEFINER, service_role
-- surface) contain no is_online check. Backstop with a trigger so EVERY batch
-- assignment path — both join RPCs, present and future — rejects offline riders.
-- Clearing a batch (batch_id -> NULL, e.g. admin cancel cleanup) is unaffected.

CREATE OR REPLACE FUNCTION public.reject_offline_batch_assign()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_online BOOLEAN;
BEGIN
  IF NEW.batch_id IS NOT NULL
     AND (OLD.batch_id IS NULL OR OLD.batch_id <> NEW.batch_id) THEN
    IF NEW.rider_id IS NULL THEN
      RAISE EXCEPTION 'batch assignment rejected: no rider on order %', NEW.id;
    END IF;
    SELECT is_online INTO v_online FROM public.riders WHERE id = NEW.rider_id;
    IF NOT FOUND OR v_online IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'batch assignment rejected: rider % is offline', NEW.rider_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_reject_offline_batch_assign ON public.orders;
CREATE TRIGGER trg_reject_offline_batch_assign
  BEFORE UPDATE OF batch_id ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.reject_offline_batch_assign();
