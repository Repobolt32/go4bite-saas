-- BUG-021: customers table is never populated on fresh clones.
--
-- The live deployment upserted a customers row (name/address/total_orders) on
-- every new order, but that behavior was never captured in a migration — the
-- table exists in the baseline schema (phone UNIQUE, total_orders,
-- updated_at) yet nothing writes to it. Fresh clones therefore return zero
-- rows for any customer lookup (PGRST116 in db_integration), and the table
-- is dead weight.
--
-- Fix: restore the behavior as a neutral trigger. Upserts by phone, counts
-- orders, refreshes name/address when the order supplies them.

CREATE OR REPLACE FUNCTION public.upsert_customer_from_order()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.customer_phone IS NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.customers (phone, name, address, total_orders)
  VALUES (NEW.customer_phone, NEW.customer_name, NEW.delivery_address, 1)
  ON CONFLICT (phone) DO UPDATE
  SET name = COALESCE(EXCLUDED.name, customers.name),
      address = COALESCE(EXCLUDED.address, customers.address),
      total_orders = customers.total_orders + 1,
      updated_at = now();

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_customer_from_order() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_upsert_customer_from_order ON public.orders;
CREATE TRIGGER trg_upsert_customer_from_order
  AFTER INSERT ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.upsert_customer_from_order();
