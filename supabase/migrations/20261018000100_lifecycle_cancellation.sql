-- Part B: cancellation audit columns + a hard block on cancelled -> delivered.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS cancellation_stage SMALLINT;
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS cancellation_refund_amount NUMERIC(10,2);

-- Belt-and-braces (SPEC Part C): a cancelled order must never reach 'delivered'
-- regardless of which code path attempts it.
CREATE OR REPLACE FUNCTION public.block_deliver_cancelled()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF OLD.order_status = 'cancelled' AND NEW.order_status = 'delivered' THEN
    RAISE EXCEPTION 'cancelled order % cannot be marked delivered', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_block_deliver_cancelled ON public.orders;
CREATE TRIGGER trg_block_deliver_cancelled
  BEFORE UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.block_deliver_cancelled();
