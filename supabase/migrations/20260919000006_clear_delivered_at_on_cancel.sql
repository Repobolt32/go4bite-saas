-- HUNT-001: a cancelled order must never retain delivered_at.
--
-- Live row #GR-4700 (b29204fa-d1f2-4181-83b2-467a093f72e7) was 'cancelled'
-- with delivered_at 2026-06-04T19:39:20.668Z — an impossible lifecycle state.
-- Neither cancel writer (orderActions.cancelOrder, adminActions.updateOrderStatus)
-- nor the DB-side auto-cancel RPCs cleared the stamp.
--
-- This migration:
--   1. Backfills every cancelled order with a stale delivered_at to NULL.
--   2. Adds a BEFORE trigger so every future transition to 'cancelled'
--      (app code, auto_reject_expired_orders, auto-cancel cron) clears it.
-- The app cancel paths also set delivered_at: null explicitly (unit-tested).

UPDATE public.orders
SET delivered_at = NULL
WHERE order_status = 'cancelled'
  AND delivered_at IS NOT NULL;

CREATE OR REPLACE FUNCTION public.clear_delivered_at_on_cancel()
RETURNS trigger AS $$
BEGIN
  IF NEW.order_status = 'cancelled' THEN
    NEW.delivered_at := NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_clear_delivered_at_on_cancel ON public.orders;
CREATE TRIGGER trg_clear_delivered_at_on_cancel
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW EXECUTE FUNCTION public.clear_delivered_at_on_cancel();
