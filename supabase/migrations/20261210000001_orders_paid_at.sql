-- Migration: 20261210000001_orders_paid_at.sql
-- S1-02: server-written capture timestamp on the order.
--
-- Online orders are created as `created`/`pending` and only become
-- `confirmed`/`paid` after verified capture. The capture time must come from
-- the server (DB clock), never from a client payload. This additive column is
-- the release anchor for the owner bell in later S1 tickets.
--
-- Restaurant-neutral and replay-safe: one nullable column + one trigger. No
-- drops, no backfill, no NOT NULL enforcement (S6).

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;

-- Whenever payment_status transitions to 'paid', stamp the capture time from
-- the database clock. Covers client callback verification, the webhook handler,
-- the reconcile cron, and the late-capture revive path with one rule.
CREATE OR REPLACE FUNCTION public.set_order_paid_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.payment_status = 'paid'
     AND (TG_OP = 'INSERT' OR OLD.payment_status IS DISTINCT FROM 'paid')
     AND NEW.paid_at IS NULL THEN
    NEW.paid_at := now();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_order_paid_at() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_orders_set_paid_at ON public.orders;
CREATE TRIGGER trg_orders_set_paid_at
  BEFORE INSERT OR UPDATE ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.set_order_paid_at();

CREATE INDEX IF NOT EXISTS idx_orders_paid_at
  ON public.orders (paid_at);
