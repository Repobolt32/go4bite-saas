-- Phase 3 (Item 2): WhatsApp confirmation outbox, triggers, RPCs, and order consent.
-- Restaurant-neutral: no per-restaurant values.

-- 1. Orders table consent columns
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS whatsapp_opt_in BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS whatsapp_opt_in_at TIMESTAMPTZ;

-- 2. WhatsApp outbox table
CREATE TABLE IF NOT EXISTS public.whatsapp_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID REFERENCES public.restaurants(id) ON DELETE CASCADE,
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL DEFAULT 'order_confirmation',
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  provider_message_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ,
  CONSTRAINT uq_whatsapp_outbox_order_event UNIQUE (order_id, event_type)
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_outbox_pending
  ON public.whatsapp_outbox (next_attempt_at)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_whatsapp_outbox_tenant_pending
  ON public.whatsapp_outbox (restaurant_id, next_attempt_at)
  WHERE status = 'pending';

ALTER TABLE public.whatsapp_outbox ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.whatsapp_outbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.whatsapp_outbox TO service_role;

-- 3. Enqueue RPC with strict eligibility and exception-safety
CREATE OR REPLACE FUNCTION public.enqueue_whatsapp_confirmation(
  p_order_id UUID,
  p_event_type TEXT DEFAULT 'order_confirmation'
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order RECORD;
BEGIN
  SELECT restaurant_id, whatsapp_opt_in, created_at, order_status, payment_method, payment_status
    INTO v_order
    FROM public.orders
   WHERE id = p_order_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- Eligibility: explicit consent, fresh (<24h), valid active status, and paid / COD
  IF COALESCE(v_order.whatsapp_opt_in, false) = true
     AND v_order.created_at > (now() - interval '24 hours')
     AND v_order.order_status IN ('confirmed', 'preparing', 'out_for_delivery')
     AND (v_order.payment_method = 'cod' OR v_order.payment_status = 'paid') THEN
    INSERT INTO public.whatsapp_outbox (restaurant_id, order_id, event_type)
    VALUES (v_order.restaurant_id, p_order_id, COALESCE(p_event_type, 'order_confirmation'))
    ON CONFLICT (order_id, event_type) DO NOTHING;
  END IF;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'enqueue_whatsapp_confirmation failed for order %: %', p_order_id, SQLERRM;
  RETURN;
END;
$$;

REVOKE ALL ON FUNCTION public.enqueue_whatsapp_confirmation(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enqueue_whatsapp_confirmation(UUID, TEXT)
  TO service_role;

-- 4. Trigger on orders
CREATE OR REPLACE FUNCTION public.trigger_enqueue_whatsapp_confirmation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM public.enqueue_whatsapp_confirmation(NEW.id, 'order_confirmation');
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enqueue_whatsapp_confirmation ON public.orders;
CREATE TRIGGER trg_enqueue_whatsapp_confirmation
  AFTER INSERT OR UPDATE OF order_status, payment_status
  ON public.orders
  FOR EACH ROW
  EXECUTE FUNCTION public.trigger_enqueue_whatsapp_confirmation();

-- 5. Claim RPC with row locking (FOR UPDATE SKIP LOCKED)
CREATE OR REPLACE FUNCTION public.claim_whatsapp_outbox(
  p_limit INTEGER DEFAULT 5,
  p_restaurant_id UUID DEFAULT NULL
) RETURNS TABLE (
  id UUID,
  restaurant_id UUID,
  order_id UUID,
  event_type TEXT,
  status TEXT,
  attempts INTEGER,
  next_attempt_at TIMESTAMPTZ,
  last_error TEXT,
  provider_message_id TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY
  WITH claimable AS (
    SELECT o.id
    FROM public.whatsapp_outbox o
    WHERE (p_restaurant_id IS NULL OR o.restaurant_id = p_restaurant_id)
      AND (
        (o.status = 'pending' AND o.next_attempt_at <= now())
        OR (o.status = 'sending' AND o.updated_at < now() - interval '10 minutes')
      )
    ORDER BY o.next_attempt_at ASC
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.whatsapp_outbox
     SET status = 'sending',
         attempts = public.whatsapp_outbox.attempts + 1,
         updated_at = now()
   WHERE public.whatsapp_outbox.id IN (SELECT claimable.id FROM claimable)
  RETURNING public.whatsapp_outbox.*;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_whatsapp_outbox(INTEGER, UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_whatsapp_outbox(INTEGER, UUID)
  TO service_role;

-- 6. Finish RPC
CREATE OR REPLACE FUNCTION public.finish_whatsapp_outbox(
  p_id UUID,
  p_status TEXT,
  p_error TEXT DEFAULT NULL,
  p_provider_message_id TEXT DEFAULT NULL,
  p_next_attempt_at TIMESTAMPTZ DEFAULT NULL
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.whatsapp_outbox
     SET status = p_status,
         last_error = p_error,
         provider_message_id = p_provider_message_id,
         next_attempt_at = COALESCE(p_next_attempt_at, next_attempt_at),
         updated_at = now(),
         sent_at = CASE WHEN p_status = 'sent' THEN now() ELSE sent_at END
   WHERE id = p_id
     AND status = 'sending';
END;
$$;

REVOKE ALL ON FUNCTION public.finish_whatsapp_outbox(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_whatsapp_outbox(UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ)
  TO service_role;

-- 7. Replace create_order_with_items adding whatsapp_opt_in and whatsapp_opt_in_at
CREATE OR REPLACE FUNCTION public.create_order_with_items(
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
  v_idx INTEGER;
  v_snapshot_price NUMERIC;
  v_line_price NUMERIC;
  v_snapshot_qty INTEGER;
  v_line_qty INTEGER;
BEGIN
  v_idempotency_key := p_order->>'idempotency_key';

  -- Fast path: return existing order if idempotency_key matched
  IF v_idempotency_key IS NOT NULL AND v_idempotency_key <> '' THEN
    SELECT id INTO v_order_id
    FROM public.orders
    WHERE idempotency_key = v_idempotency_key;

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
      NULLIF((p_order->>'restaurant_id'), '')::uuid,
      COALESCE((p_order->>'delivery_code_required')::boolean, false),
      NULLIF(p_order->>'delivery_code_hash', ''),
      NULLIF(p_order->>'delivery_code_encrypted', ''),
      COALESCE((p_order->>'whatsapp_opt_in')::boolean, false),
      CASE WHEN (p_order->>'whatsapp_opt_in')::boolean = true THEN now() ELSE NULL END
    RETURNING id INTO v_order_id;
  EXCEPTION WHEN unique_violation THEN
    -- Concurrent insert race with identical idempotency_key
    IF v_idempotency_key IS NOT NULL AND v_idempotency_key <> '' THEN
      SELECT id INTO v_order_id
      FROM public.orders
      WHERE idempotency_key = v_idempotency_key;
      IF v_order_id IS NOT NULL THEN
        RETURN v_order_id;
      END IF;
    END IF;
    RAISE;
  END;

  INSERT INTO public.order_items (order_id, menu_item_id, price_at_order, quantity)
  SELECT v_order_id,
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

ALTER FUNCTION public.create_order_with_items(jsonb, jsonb)
  SET search_path = public;

REVOKE ALL ON FUNCTION public.create_order_with_items(jsonb, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order_with_items(jsonb, jsonb)
  TO service_role;
