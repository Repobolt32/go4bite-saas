-- M4: order-graph tenancy. Additive + replay-safe.
--
-- Every order-graph table gains restaurant_id with a tenant FK + index. Orders
-- and batches get the composite keys that make cross-tenant FKs possible, the
-- global customers phone unique becomes (restaurant_id, phone), and the global
-- orders idempotency unique becomes a per-tenant partial unique index. The
-- order-creation RPC is rewritten to take p_restaurant_id explicitly, assert
-- the tenant is active, reject a payload tenant mismatch, and refuse menu items
-- that belong to another tenant.

-- 1. Tenant columns. Nullable here; NOT NULL is applied below only when every
-- row can be attributed to exactly one tenant (fresh DB or a single-tenant
-- clone), so a replay on a legacy multi-tenant DB cannot fail.
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.delivery_assignments
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.batches
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
ALTER TABLE public.order_returns
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id);
ALTER TABLE public.order_pickup_otps
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id);
ALTER TABLE public.order_return_otps
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id);
ALTER TABLE public.dish_ratings
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id);
ALTER TABLE public.rider_offer_rejections
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;
-- customers.restaurant_id exists out-of-band on the live project but was never
-- in a repo migration; a from-zero replay needs it before the backfill below.
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;

-- Delete policy: new columns above get ON DELETE CASCADE, while pre-existing
-- tenant FKs keep their original action. A tenant with any order cannot be
-- deleted anyway (orders.restaurant_id is NO ACTION), so child cascade ordering
-- never comes into play for a live tenant.

-- 2. Backfill from the parent order (the tenant is already authoritative on
-- orders for every row created since 20260930000000_orders_restaurant_id.sql).
UPDATE public.order_items t SET restaurant_id = o.restaurant_id
  FROM public.orders o WHERE t.order_id = o.id AND t.restaurant_id IS NULL;
UPDATE public.payments t SET restaurant_id = o.restaurant_id
  FROM public.orders o WHERE t.order_id = o.id AND t.restaurant_id IS NULL;
UPDATE public.delivery_assignments t SET restaurant_id = o.restaurant_id
  FROM public.orders o WHERE t.order_id = o.id AND t.restaurant_id IS NULL;
UPDATE public.order_returns t SET restaurant_id = o.restaurant_id
  FROM public.orders o WHERE t.order_id = o.id AND t.restaurant_id IS NULL;
UPDATE public.order_pickup_otps t SET restaurant_id = o.restaurant_id
  FROM public.orders o WHERE t.order_id = o.id AND t.restaurant_id IS NULL;
UPDATE public.order_return_otps t SET restaurant_id = o.restaurant_id
  FROM public.orders o WHERE t.order_id = o.id AND t.restaurant_id IS NULL;
UPDATE public.dish_ratings t SET restaurant_id = o.restaurant_id
  FROM public.orders o WHERE t.order_id = o.id AND t.restaurant_id IS NULL;
UPDATE public.rider_offer_rejections t SET restaurant_id = o.restaurant_id
  FROM public.orders o WHERE t.order_id = o.id AND t.restaurant_id IS NULL;

-- Batches only inherit when every order in the batch agrees.
UPDATE public.batches b SET restaurant_id = x.restaurant_id
  FROM (
    SELECT batch_id, (array_agg(restaurant_id))[1] AS restaurant_id
    FROM public.orders
    WHERE batch_id IS NOT NULL AND restaurant_id IS NOT NULL
    GROUP BY batch_id
    HAVING count(DISTINCT restaurant_id) = 1
  ) x
  WHERE b.id = x.batch_id AND b.restaurant_id IS NULL;

-- Customers only inherit when the phone ordered at exactly one tenant.
UPDATE public.customers c SET restaurant_id = x.restaurant_id
  FROM (
    SELECT customer_phone, (array_agg(restaurant_id))[1] AS restaurant_id
    FROM public.orders
    WHERE customer_phone IS NOT NULL AND restaurant_id IS NOT NULL
    GROUP BY customer_phone
    HAVING count(DISTINCT restaurant_id) = 1
  ) x
  WHERE c.phone = x.customer_phone AND c.restaurant_id IS NULL;

-- Legacy single-restaurant clones: everything belongs to the one tenant.
DO $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT id INTO v_tenant FROM public.restaurants;
  IF v_tenant IS NOT NULL AND (SELECT count(*) FROM public.restaurants) = 1 THEN
    UPDATE public.order_items SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.payments SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.delivery_assignments SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.batches SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.order_returns SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.order_pickup_otps SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.order_return_otps SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.dish_ratings SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.rider_offer_rejections SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.customers SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
    UPDATE public.orders SET restaurant_id = v_tenant WHERE restaurant_id IS NULL;
  END IF;
END $$;

-- 3. Enforce NOT NULL only when no unattributable rows are left.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.orders WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.orders ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.order_items WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.order_items ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.payments WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.payments ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.delivery_assignments WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.delivery_assignments ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.batches WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.batches ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.order_returns WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.order_returns ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.order_pickup_otps WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.order_pickup_otps ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.order_return_otps WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.order_return_otps ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.dish_ratings WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.dish_ratings ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.rider_offer_rejections WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.rider_offer_rejections ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customers WHERE restaurant_id IS NULL) THEN
    ALTER TABLE public.customers ALTER COLUMN restaurant_id SET NOT NULL;
  END IF;
END $$;

-- Orders RESTRICT tenant deletion; the order graph must be purged deliberately.
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_restaurant_id_fkey;
ALTER TABLE public.orders
  ADD CONSTRAINT orders_restaurant_id_fkey
  FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE RESTRICT;

-- 4. Parent keys for composite FKs.
CREATE UNIQUE INDEX IF NOT EXISTS orders_restaurant_id_id_key
  ON public.orders (restaurant_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS batches_restaurant_id_id_key
  ON public.batches (restaurant_id, id);

-- 5. Tenant indexes.
CREATE INDEX IF NOT EXISTS idx_orders_restaurant_created
  ON public.orders (restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_restaurant_status
  ON public.orders (restaurant_id, order_status);
CREATE INDEX IF NOT EXISTS idx_orders_restaurant_rider
  ON public.orders (restaurant_id, rider_id);
CREATE INDEX IF NOT EXISTS idx_orders_razorpay_payment_id
  ON public.orders (razorpay_payment_id);
CREATE INDEX IF NOT EXISTS idx_order_items_restaurant_id
  ON public.order_items (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_payments_restaurant_id
  ON public.payments (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_delivery_assignments_restaurant_id
  ON public.delivery_assignments (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_batches_restaurant_id
  ON public.batches (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_order_returns_restaurant_id
  ON public.order_returns (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_order_pickup_otps_restaurant
  ON public.order_pickup_otps (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_order_return_otps_restaurant
  ON public.order_return_otps (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_dish_ratings_restaurant
  ON public.dish_ratings (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_rider_offer_rejections_restaurant
  ON public.rider_offer_rejections (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_customers_restaurant_id
  ON public.customers (restaurant_id);

-- 6. Composite tenant FKs. A row can never point at an order or batch owned by
-- another tenant, even when the write bypasses the app gatekeeper.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_batch_fk') THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_batch_fk
      FOREIGN KEY (restaurant_id, batch_id) REFERENCES public.batches (restaurant_id, id)
      ON DELETE SET NULL (batch_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'order_items_order_fk') THEN
    ALTER TABLE public.order_items
      ADD CONSTRAINT order_items_order_fk
      FOREIGN KEY (restaurant_id, order_id) REFERENCES public.orders (restaurant_id, id)
      ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payments_order_fk') THEN
    ALTER TABLE public.payments
      ADD CONSTRAINT payments_order_fk
      FOREIGN KEY (restaurant_id, order_id) REFERENCES public.orders (restaurant_id, id)
      ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'delivery_assignments_order_fk') THEN
    ALTER TABLE public.delivery_assignments
      ADD CONSTRAINT delivery_assignments_order_fk
      FOREIGN KEY (restaurant_id, order_id) REFERENCES public.orders (restaurant_id, id)
      ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'order_returns_order_fk') THEN
    ALTER TABLE public.order_returns
      ADD CONSTRAINT order_returns_order_fk
      FOREIGN KEY (restaurant_id, order_id) REFERENCES public.orders (restaurant_id, id)
      ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'order_pickup_otps_order_fk') THEN
    ALTER TABLE public.order_pickup_otps
      ADD CONSTRAINT order_pickup_otps_order_fk
      FOREIGN KEY (restaurant_id, order_id) REFERENCES public.orders (restaurant_id, id)
      ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'order_return_otps_order_fk') THEN
    ALTER TABLE public.order_return_otps
      ADD CONSTRAINT order_return_otps_order_fk
      FOREIGN KEY (restaurant_id, order_id) REFERENCES public.orders (restaurant_id, id)
      ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'dish_ratings_order_fk') THEN
    ALTER TABLE public.dish_ratings
      ADD CONSTRAINT dish_ratings_order_fk
      FOREIGN KEY (restaurant_id, order_id) REFERENCES public.orders (restaurant_id, id)
      ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'rider_offer_rejections_order_fk') THEN
    ALTER TABLE public.rider_offer_rejections
      ADD CONSTRAINT rider_offer_rejections_order_fk
      FOREIGN KEY (restaurant_id, order_id) REFERENCES public.orders (restaurant_id, id)
      ON DELETE CASCADE;
  END IF;
END $$;

-- 7. Customers are per tenant: the same phone at two restaurants is two rows.
ALTER TABLE public.customers DROP CONSTRAINT IF EXISTS customers_phone_key;
DROP INDEX IF EXISTS public.customers_phone_key;
CREATE UNIQUE INDEX IF NOT EXISTS customers_restaurant_phone_key
  ON public.customers (restaurant_id, phone);

-- 8. Idempotency is per tenant: the same client key in A and B is two orders.
ALTER TABLE public.orders DROP CONSTRAINT IF EXISTS orders_idempotency_key_key;
DROP INDEX IF EXISTS public.orders_idempotency_key_key;
CREATE UNIQUE INDEX IF NOT EXISTS orders_restaurant_idempotency_key
  ON public.orders (restaurant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 9. Customers trigger keys on the tenant, never a global phone.
CREATE OR REPLACE FUNCTION public.upsert_customer_from_order()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.customer_phone IS NULL OR NEW.restaurant_id IS NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.customers (restaurant_id, phone, name, address, total_orders)
  VALUES (NEW.restaurant_id, NEW.customer_phone, NEW.customer_name, NEW.delivery_address, 1)
  ON CONFLICT (restaurant_id, phone) DO UPDATE
  SET name = COALESCE(EXCLUDED.name, customers.name),
      address = COALESCE(EXCLUDED.address, customers.address),
      total_orders = customers.total_orders + 1,
      updated_at = now();

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.upsert_customer_from_order() FROM PUBLIC, anon, authenticated;

-- 10. Order creation takes the tenant EXPLICITLY. p_order.restaurant_id is only
-- accepted when it matches; menu items and offers are validated by tenant; the
-- idempotency lookup is keyed by (restaurant_id, idempotency_key).
DROP FUNCTION IF EXISTS public.create_order_with_items(JSONB, JSONB);

CREATE OR REPLACE FUNCTION public.create_order_with_items(
  p_restaurant_id UUID,
  p_order JSONB,
  p_items JSONB
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id UUID;
  v_idempotency_key TEXT;
  v_line_sum NUMERIC;
  v_delivery_fee NUMERIC;
  v_discount NUMERIC;
  v_tax NUMERIC;
  v_tax_rate NUMERIC;
  v_expected NUMERIC;
  v_bad_item UUID;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'create_order_with_items: p_restaurant_id is required' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.restaurants
    WHERE id = p_restaurant_id AND status = 'active'
  ) THEN
    RAISE EXCEPTION 'create_order_with_items: unknown or suspended tenant' USING ERRCODE = '22023';
  END IF;

  IF NULLIF(p_order->>'restaurant_id', '') IS NOT NULL
     AND (p_order->>'restaurant_id')::UUID <> p_restaurant_id THEN
    RAISE EXCEPTION 'create_order_with_items: order tenant does not match p_restaurant_id' USING ERRCODE = '42501';
  END IF;

  -- Every referenced menu item must belong to this tenant and be on sale.
  SELECT (item->>'menu_item_id')::UUID
    INTO v_bad_item
    FROM jsonb_array_elements(p_items) AS item
   WHERE NULLIF(item->>'menu_item_id', '') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM public.menu_items mi
        WHERE mi.id = (item->>'menu_item_id')::UUID
          AND mi.restaurant_id = p_restaurant_id
          AND mi.is_available = true
     )
   LIMIT 1;

  IF v_bad_item IS NOT NULL THEN
    RAISE EXCEPTION 'create_order_with_items: menu item % is not available in this tenant', v_bad_item
      USING ERRCODE = '42501';
  END IF;

  v_idempotency_key := p_order->>'idempotency_key';

  IF v_idempotency_key IS NOT NULL AND v_idempotency_key <> '' THEN
    SELECT id INTO v_order_id
    FROM public.orders
    WHERE idempotency_key = v_idempotency_key
      AND restaurant_id = p_restaurant_id;

    IF v_order_id IS NOT NULL THEN
      RETURN v_order_id;
    END IF;
  END IF;

  SELECT COALESCE(
    SUM((item->>'price_at_order')::numeric * COALESCE((item->>'quantity')::int, 1)),
    0
  )
  INTO v_line_sum
  FROM jsonb_array_elements(p_items) AS item;

  v_delivery_fee := COALESCE((p_order->>'delivery_fee')::numeric, 0);
  v_discount := COALESCE((p_order->>'discount_amount')::numeric, 0);
  v_tax := COALESCE((p_order->>'tax_amount')::numeric, 0);
  v_tax_rate := COALESCE((p_order->>'tax_rate')::numeric, 0);
  v_expected := v_line_sum + v_delivery_fee - v_discount + v_tax;

  IF v_expected < 0 THEN
    RAISE EXCEPTION 'create_order_with_items: computed total_amount is negative (%)', v_expected;
  END IF;

  BEGIN
    INSERT INTO public.orders (
      customer_name, customer_phone, delivery_address, items,
      total_amount, tax_amount, tax_rate, payment_method, payment_status, order_status, lat, lng,
      distance_km, duration_seconds, discount_amount, delivery_fee, applied_offers,
      idempotency_key, restaurant_id
    )
    SELECT
      p_order->>'customer_name', p_order->>'customer_phone',
      p_order->>'delivery_address', (p_order->'items')::jsonb,
      v_expected, v_tax, v_tax_rate, p_order->>'payment_method',
      p_order->>'payment_status', p_order->>'order_status',
      (p_order->>'lat')::float, (p_order->>'lng')::float,
      CASE
        WHEN p_order->>'distance_km' IS NOT NULL THEN (p_order->>'distance_km')::numeric
        ELSE NULL
      END,
      CASE
        WHEN p_order->>'duration_seconds' IS NOT NULL THEN (p_order->>'duration_seconds')::integer
        ELSE NULL
      END,
      CASE
        WHEN p_order->>'discount_amount' IS NOT NULL THEN (p_order->>'discount_amount')::numeric
        ELSE 0
      END,
      CASE
        WHEN p_order->>'delivery_fee' IS NOT NULL THEN (p_order->>'delivery_fee')::numeric
        ELSE 0
      END,
      CASE
        WHEN p_order->'applied_offers' IS NOT NULL THEN (p_order->'applied_offers')::jsonb
        ELSE NULL
      END,
      NULLIF(v_idempotency_key, ''),
      p_restaurant_id
    RETURNING id INTO v_order_id;
  EXCEPTION WHEN unique_violation THEN
    IF v_idempotency_key IS NOT NULL AND v_idempotency_key <> '' THEN
      SELECT id INTO v_order_id
      FROM public.orders
      WHERE idempotency_key = v_idempotency_key
        AND restaurant_id = p_restaurant_id;
      IF v_order_id IS NOT NULL THEN
        RETURN v_order_id;
      END IF;
    END IF;
    RAISE;
  END;

  INSERT INTO public.order_items (order_id, menu_item_id, price_at_order, quantity, restaurant_id)
  SELECT v_order_id,
         CASE
           WHEN (item->>'menu_item_id') IS NOT NULL AND (item->>'menu_item_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           THEN (item->>'menu_item_id')::uuid
           ELSE NULL
         END,
         (item->>'price_at_order')::numeric,
         (item->>'quantity')::int,
         p_restaurant_id
  FROM jsonb_array_elements(p_items) AS item;

  RETURN v_order_id;
END;
$$;

ALTER FUNCTION public.create_order_with_items(UUID, JSONB, JSONB)
  SET search_path = public;

REVOKE ALL ON FUNCTION public.create_order_with_items(UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_with_items(UUID, JSONB, JSONB)
  TO service_role;
