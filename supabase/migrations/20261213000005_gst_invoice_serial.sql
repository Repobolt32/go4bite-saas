-- Allocate each restaurant's GST invoice serial on its first tax bill print.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS invoice_number text,
  ADD COLUMN IF NOT EXISTS invoice_fy text,
  ADD COLUMN IF NOT EXISTS invoice_issued_at timestamptz;

CREATE TABLE IF NOT EXISTS public.invoice_fy_counters (
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  invoice_fy text NOT NULL,
  last_serial integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, invoice_fy)
);

ALTER TABLE public.invoice_fy_counters ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.invoice_fy_counters FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.invoice_fy_counters TO service_role;

CREATE UNIQUE INDEX IF NOT EXISTS orders_tenant_invoice_number_idx
  ON public.orders (restaurant_id, invoice_fy, invoice_number)
  WHERE invoice_number IS NOT NULL;

CREATE OR REPLACE FUNCTION public.allocate_order_invoice_number(p_restaurant_id uuid, p_order_id uuid)
RETURNS TABLE (invoice_number text, invoice_fy text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order record;
  v_fy_start timestamp;
  v_fy text;
  v_serial text;
  v_invoice_number text;
BEGIN
  SELECT o.order_status, o.invoice_number, o.invoice_fy INTO v_order
    FROM public.orders AS o
   WHERE o.restaurant_id = p_restaurant_id AND o.id = p_order_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order not found';
  END IF;

  IF v_order.order_status = 'cancelled' THEN
    RAISE EXCEPTION 'Cannot allocate an invoice number for a cancelled order';
  END IF;

  IF v_order.invoice_number IS NOT NULL THEN
    RETURN QUERY SELECT v_order.invoice_number, v_order.invoice_fy;
    RETURN;
  END IF;

  -- Shifting April to January puts every month in the financial start year.
  v_fy_start := (now() AT TIME ZONE 'Asia/Kolkata') - interval '3 months';
  v_fy := to_char(v_fy_start, 'YY') || '-' || to_char(v_fy_start + interval '1 year', 'YY');

  INSERT INTO public.invoice_fy_counters AS counter (restaurant_id, invoice_fy, last_serial, updated_at)
    VALUES (p_restaurant_id, v_fy, 1, now())
    ON CONFLICT ON CONSTRAINT invoice_fy_counters_pkey DO UPDATE
      SET last_serial = counter.last_serial + 1, updated_at = now()
    RETURNING counter.last_serial::text INTO v_serial;

  v_invoice_number := 'INV/' || v_fy || '/' || lpad(v_serial, greatest(4, length(v_serial)), '0');

  UPDATE public.orders AS o
     SET invoice_number = v_invoice_number, invoice_fy = v_fy, invoice_issued_at = now()
   WHERE o.restaurant_id = p_restaurant_id AND o.id = p_order_id;

  RETURN QUERY SELECT v_invoice_number, v_fy;
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_order_invoice_number(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.allocate_order_invoice_number(uuid, uuid) TO service_role;
