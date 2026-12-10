-- Migration: 20261210000000_order_graph_tenancy.sql
-- S1-01: tenant-owned order graph.
--
-- Every order, item, payment and customer row belongs to exactly one tenant.
-- Child rows inherit the parent order's tenant; order creation takes the
-- server-resolved tenant (p_restaurant_id) and never trusts a payload tenant.
--
-- Restaurant-neutral and replay-safe: no table/column drops, no data rewrite
-- beyond the unambiguous parent-order backfill below. NOT NULL enforcement on
-- these columns is deliberately left to S6.

-- ---------------------------------------------------------------------------
-- 1. Tenant columns on the order graph.
--    Nullable until S6; the RPC and the gatekeeper always supply a tenant.
-- ---------------------------------------------------------------------------
ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;

ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;

ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE;

-- ---------------------------------------------------------------------------
-- 2. Unique support for composite (order_id, restaurant_id) foreign keys.
--    orders.id is already the PK, so this is an additive uniqueness witness,
--    not a new business rule.
-- ---------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS orders_id_restaurant_id_key
  ON public.orders (id, restaurant_id);

-- ---------------------------------------------------------------------------
-- 3. Backfill child tenants from the parent order only.
--    A child row with no parent order keeps NULL restaurant_id: there is no
--    unambiguous tenant to copy, and guessing would violate A-vs-B isolation.
--    Customers have no parent-order relationship, so they are not backfilled;
--    new customer rows are stamped by the order trigger below.
--
--    order_items is guarded by an immutability trigger that blocks every
--    UPDATE. Pause it for the tenant-metadata backfill only, then re-enable it
--    in the same transaction (a failure rolls both changes back).
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public.order_items'::regclass
      AND tgname = 'trg_order_items_immutable'
      AND NOT tgisinternal
  ) THEN
    ALTER TABLE public.order_items DISABLE TRIGGER trg_order_items_immutable;
  END IF;
END;
$$;

UPDATE public.order_items oi
SET restaurant_id = o.restaurant_id
FROM public.orders o
WHERE oi.order_id = o.id
  AND oi.restaurant_id IS NULL
  AND o.restaurant_id IS NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_trigger
    WHERE tgrelid = 'public.order_items'::regclass
      AND tgname = 'trg_order_items_immutable'
      AND NOT tgisinternal
  ) THEN
    ALTER TABLE public.order_items ENABLE TRIGGER trg_order_items_immutable;
  END IF;
END;
$$;

UPDATE public.payments p
SET restaurant_id = o.restaurant_id
FROM public.orders o
WHERE p.order_id = o.id
  AND p.restaurant_id IS NULL
  AND o.restaurant_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. Indexes. Child tenant reads and tenant-scoped order lists use these.
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_order_items_restaurant_id
  ON public.order_items (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_payments_restaurant_id
  ON public.payments (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_customers_restaurant_id
  ON public.customers (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_orders_restaurant_created_at
  ON public.orders (restaurant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_restaurant_order_status
  ON public.orders (restaurant_id, order_status);
CREATE INDEX IF NOT EXISTS idx_orders_restaurant_rider_id
  ON public.orders (restaurant_id, rider_id);
CREATE INDEX IF NOT EXISTS idx_orders_razorpay_payment_id
  ON public.orders (razorpay_payment_id);

-- ---------------------------------------------------------------------------
-- 5. Composite FKs: a child row's tenant must match its parent order's tenant.
--    MATCH SIMPLE keeps legacy rows with a NULL tenant valid until S6.
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'order_items_order_restaurant_fkey'
  ) THEN
    ALTER TABLE public.order_items
      ADD CONSTRAINT order_items_order_restaurant_fkey
      FOREIGN KEY (order_id, restaurant_id)
      REFERENCES public.orders (id, restaurant_id)
      ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'payments_order_restaurant_fkey'
  ) THEN
    ALTER TABLE public.payments
      ADD CONSTRAINT payments_order_restaurant_fkey
      FOREIGN KEY (order_id, restaurant_id)
      REFERENCES public.orders (id, restaurant_id)
      ON DELETE CASCADE;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. customers: replace the global phone unique with a per-tenant one.
--    Only the obsolete unique constraint/index is dropped; no rows or columns.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_phone_attnum SMALLINT;
  r RECORD;
BEGIN
  SELECT attnum INTO v_phone_attnum
  FROM pg_attribute
  WHERE attrelid = 'public.customers'::regclass
    AND attname = 'phone'
    AND NOT attisdropped;

  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.customers'::regclass
      AND contype = 'u'
      AND conkey = ARRAY[v_phone_attnum]
  LOOP
    EXECUTE format('ALTER TABLE public.customers DROP CONSTRAINT %I', r.conname);
  END LOOP;

  -- Standalone unique indexes on phone (not constraint-backed).
  FOR r IN
    SELECT c.relname AS indexname
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
    WHERE i.indrelid = 'public.customers'::regclass
      AND i.indisunique
      AND NOT i.indisprimary
      AND i.indnatts = 1
      AND a.attname = 'phone'
      AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = i.indexrelid)
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.indexname);
  END LOOP;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS customers_restaurant_id_phone_key
  ON public.customers (restaurant_id, phone);

-- ---------------------------------------------------------------------------
-- 7. orders: replace the global idempotency unique with a per-tenant one.
--    The replay lookup in the RPC and in the server action is tenant-scoped,
--    so the same key at two tenants creates one order at each.
-- ---------------------------------------------------------------------------
DO $$
DECLARE
  v_key_attnum SMALLINT;
  r RECORD;
BEGIN
  SELECT attnum INTO v_key_attnum
  FROM pg_attribute
  WHERE attrelid = 'public.orders'::regclass
    AND attname = 'idempotency_key'
    AND NOT attisdropped;

  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.orders'::regclass
      AND contype = 'u'
      AND conkey = ARRAY[v_key_attnum]
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', r.conname);
  END LOOP;

  FOR r IN
    SELECT c.relname AS indexname
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
    WHERE i.indrelid = 'public.orders'::regclass
      AND i.indisunique
      AND NOT i.indisprimary
      AND i.indnatts = 1
      AND a.attname = 'idempotency_key'
      AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = i.indexrelid)
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS public.%I', r.indexname);
  END LOOP;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS orders_restaurant_idempotency
  ON public.orders (restaurant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 8. Customer upsert trigger: key on (restaurant_id, phone), never globally.
--    A legacy order without a tenant creates no global customer row.
-- ---------------------------------------------------------------------------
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

  IF NEW.restaurant_id IS NULL THEN
    RAISE WARNING 'upsert_customer_from_order: order % has no restaurant_id; skipping customer upsert', NEW.id;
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

-- ---------------------------------------------------------------------------
-- 9. Order creation RPC: the server tenant is the only tenant source.
--    - p_restaurant_id is required and stamped on orders + order_items.
--    - A payload restaurant_id is only checked for disagreement and ignored.
--    - The idempotency fast path and race handler are tenant-scoped.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_order_with_items(
  p_order JSONB,
  p_items JSONB,
  p_restaurant_id UUID
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_order_id UUID;
  v_idempotency_key TEXT;
  v_payload_restaurant_text TEXT;
  v_payload_restaurant_id UUID;
  v_line_sum NUMERIC;
  v_delivery_fee NUMERIC;
  v_discount NUMERIC;
  v_tax NUMERIC;
  v_tax_rate NUMERIC;
  v_expected NUMERIC;
  v_idx INTEGER;
  v_snapshot_price NUMERIC;
  v_line_price NUMERIC;
  v_snapshot_qty INTEGER;
  v_line_qty INTEGER;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'create_order_with_items: p_restaurant_id is required';
  END IF;

  -- A tenant in the payload may agree, but it is never trusted: the server
  -- tenant above is what every inserted row gets.
  v_payload_restaurant_text := NULLIF(p_order->>'restaurant_id', '');
  IF v_payload_restaurant_text IS NOT NULL THEN
    BEGIN
      v_payload_restaurant_id := v_payload_restaurant_text::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RAISE EXCEPTION 'create_order_with_items: invalid payload restaurant_id';
    END;
    IF v_payload_restaurant_id <> p_restaurant_id THEN
      RAISE EXCEPTION 'create_order_with_items: payload restaurant_id % does not match request tenant %',
        v_payload_restaurant_id, p_restaurant_id;
    END IF;
  END IF;

  v_idempotency_key := p_order->>'idempotency_key';

  -- Fast path: return this tenant's existing order if the key already matched.
  IF v_idempotency_key IS NOT NULL AND v_idempotency_key <> '' THEN
    SELECT id INTO v_order_id
    FROM public.orders
    WHERE restaurant_id = p_restaurant_id
      AND idempotency_key = v_idempotency_key;

    IF v_order_id IS NOT NULL THEN
      RETURN v_order_id;
    END IF;
  END IF;

  -- HUNT-004: server-side line total from the authoritative item payload.
  SELECT COALESCE(
    SUM((item->>'price_at_order')::numeric * COALESCE((item->>'quantity')::int, 1)),
    0
  )
  INTO v_line_sum
  FROM jsonb_array_elements(p_items) AS item;

  -- DBI-004: the display snapshot stored on the order must describe the same
  -- lines that produce order_items and total_amount. Prices are server-derived
  -- in the app, so any disagreement means the caller is not the order action.
  IF jsonb_typeof(p_order->'items') = 'array' THEN
    IF jsonb_array_length(p_order->'items') <> jsonb_array_length(p_items) THEN
      RAISE EXCEPTION 'create_order_with_items: order items do not match item lines (length % vs %)',
        jsonb_array_length(p_order->'items'), jsonb_array_length(p_items);
    END IF;

    FOR v_idx IN 0 .. jsonb_array_length(p_items) - 1 LOOP
      v_snapshot_price := COALESCE((p_order->'items'->v_idx->>'price')::numeric, 0);
      v_line_price := COALESCE((p_items->v_idx->>'price_at_order')::numeric, 0);
      v_snapshot_qty := COALESCE((p_order->'items'->v_idx->>'quantity')::int, 1);
      v_line_qty := COALESCE((p_items->v_idx->>'quantity')::int, 1);

      IF v_snapshot_price <> v_line_price OR v_snapshot_qty <> v_line_qty THEN
        RAISE EXCEPTION 'create_order_with_items: order items do not match item lines at index %', v_idx;
      END IF;
    END LOOP;
  END IF;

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
      id, customer_name, customer_phone, delivery_address, items,
      total_amount, tax_amount, tax_rate, payment_method, payment_status, order_status, lat, lng,
      distance_km, duration_seconds, discount_amount, delivery_fee, applied_offers,
      idempotency_key, restaurant_id,
      delivery_code_required, delivery_code_hash, delivery_code_encrypted,
      whatsapp_opt_in, whatsapp_opt_in_at
    )
    SELECT
      COALESCE(NULLIF(p_order->>'id', '')::UUID, gen_random_uuid()),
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
      p_restaurant_id,
      COALESCE((p_order->>'delivery_code_required')::boolean, false),
      NULLIF(p_order->>'delivery_code_hash', ''),
      NULLIF(p_order->>'delivery_code_encrypted', ''),
      COALESCE((p_order->>'whatsapp_opt_in')::boolean, false),
      CASE WHEN (p_order->>'whatsapp_opt_in')::boolean = true THEN now() ELSE NULL END
    RETURNING id INTO v_order_id;
  EXCEPTION WHEN unique_violation THEN
    -- Concurrent insert race with the same key AT THIS TENANT only.
    IF v_idempotency_key IS NOT NULL AND v_idempotency_key <> '' THEN
      SELECT id INTO v_order_id
      FROM public.orders
      WHERE restaurant_id = p_restaurant_id
        AND idempotency_key = v_idempotency_key;
      IF v_order_id IS NOT NULL THEN
        RETURN v_order_id;
      END IF;
    END IF;
    RAISE;
  END;

  INSERT INTO public.order_items (order_id, restaurant_id, menu_item_id, price_at_order, quantity)
  SELECT v_order_id,
         p_restaurant_id,
         CASE
           WHEN (item->>'menu_item_id') IS NOT NULL AND (item->>'menu_item_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
           THEN (item->>'menu_item_id')::uuid
           ELSE NULL
         END,
         (item->>'price_at_order')::numeric,
         (item->>'quantity')::int
  FROM jsonb_array_elements(p_items) AS item;

  RETURN v_order_id;
END;
$$;

ALTER FUNCTION public.create_order_with_items(jsonb, jsonb, uuid)
  SET search_path = public;

REVOKE ALL ON FUNCTION public.create_order_with_items(jsonb, jsonb, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_with_items(jsonb, jsonb, uuid)
  TO service_role;

-- Legacy two-argument signature: retained as a refusal stub so an old caller
-- cannot create an order without a server-resolved tenant. The overload is
-- dropped in a later cutover migration, not here.
CREATE OR REPLACE FUNCTION public.create_order_with_items(
  p_order JSONB,
  p_items JSONB
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RAISE EXCEPTION 'create_order_with_items: p_restaurant_id is required (tenant must be resolved server-side)';
END;
$$;

ALTER FUNCTION public.create_order_with_items(jsonb, jsonb)
  SET search_path = public;

REVOKE ALL ON FUNCTION public.create_order_with_items(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_with_items(jsonb, jsonb)
  TO service_role;
