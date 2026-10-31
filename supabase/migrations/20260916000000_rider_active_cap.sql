-- BUG-013: enforce the rider max-2-active order cap atomically.
--
-- `acceptOrder` counts active orders and then writes in two separate roundtrips
-- (check-then-act): two concurrent accepts of different orders can both read
-- activeCount = 1 and push the rider to 3 active orders. The JS count stays as a
-- fast-path UX check, but the DB is the final enforcer — this BEFORE trigger
-- rejects any write that would leave a rider holding more than 2 non-terminal
-- orders.
--
-- Race safety: a plain COUNT(*) check would NOT serialize concurrent writers
-- (under READ COMMITTED neither sees the other's uncommitted row). The trigger
-- therefore takes a per-rider transaction-scoped advisory lock FIRST; the rival
-- blocks until the winner commits, then its COUNT (new snapshot per statement
-- in READ COMMITTED) observes the committed row and raises.
--
-- Terminal set ('delivered','cancelled') mirrors the JS check in
-- src/app/actions/riderActions.ts acceptOrder. Writes that leave the row
-- terminal (delivery, cancel) or unassigned (rider_id IS NULL) never raise.

CREATE OR REPLACE FUNCTION public.enforce_rider_active_cap()
RETURNS trigger AS $$
DECLARE
  v_other_active integer;
BEGIN
  IF NEW.rider_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.order_status IN ('delivered', 'cancelled') THEN
    RETURN NEW;
  END IF;

  -- BUG-013: serialize concurrent accepts for the same rider.
  PERFORM pg_advisory_xact_lock(hashtext(NEW.rider_id::text));

  SELECT COUNT(*) INTO v_other_active
  FROM public.orders
  WHERE rider_id = NEW.rider_id
    AND id <> NEW.id
    AND order_status NOT IN ('delivered', 'cancelled');

  IF v_other_active >= 2 THEN
    RAISE EXCEPTION 'Rider % already has 2 active orders', NEW.rider_id;
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_enforce_rider_active_cap ON public.orders;
CREATE TRIGGER trg_enforce_rider_active_cap
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.enforce_rider_active_cap();
