-- 1. Notify marker: the dashboard poll keys owner auto-complete alerts off this.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS auto_completed_at TIMESTAMPTZ NULL;

-- 2. INSERT-path guard (UPDATE path already guarded by 20260921000000).
DROP TRIGGER IF EXISTS reject_rapido_rider_assign_insert ON public.orders;
CREATE TRIGGER reject_rapido_rider_assign_insert
  BEFORE INSERT ON public.orders
  FOR EACH ROW
  WHEN (NEW.rider_id IS NOT NULL AND NEW.rapido_booked_at IS NOT NULL)
  EXECUTE FUNCTION public.reject_rapido_rider_assign();

-- 3. RPC now stamps the marker. Everything else is byte-identical to
--    20260921000001_complete_stuck_orders.sql — copy that file's function and add ONE line.
CREATE OR REPLACE FUNCTION public.auto_complete_stuck_orders()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count integer;
  v_cutoff TIMESTAMPTZ := now() - interval '2 hours';
BEGIN
  UPDATE public.orders
     SET order_status = 'delivered',
         delivered_at = now(),
         auto_completed_at = now(),
         updated_at = now()
   WHERE order_status = 'out_for_delivery'
     AND rider_id IS NULL
     AND COALESCE(rider_started_at, updated_at, created_at) < v_cutoff;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_complete_stuck_orders() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.auto_complete_stuck_orders() TO service_role;
