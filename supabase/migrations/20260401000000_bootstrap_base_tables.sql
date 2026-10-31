-- HUNT-021: fresh-DB bootstrap. No migration creates the base tables
-- (orders, order_items, payments, menu_items, categories, customers,
-- app_settings) — the live DB received them out-of-band, so a from-zero
-- replay dies at 20260419071122 (`relation "public.orders" does not exist`).
-- This earliest migration creates them IF NOT EXISTS with the columns later
-- DDL needs (indexes, CHECK constraints, views, policies, triggers); later
-- migrations extend them idempotently.

CREATE TABLE IF NOT EXISTS public.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_name TEXT,
  customer_phone TEXT,
  delivery_address TEXT,
  items JSONB,
  total_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  payment_method TEXT,
  payment_status TEXT NOT NULL DEFAULT 'pending',
  order_status TEXT NOT NULL DEFAULT 'created',
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  distance_km NUMERIC(10,2),
  duration_seconds INTEGER,
  discount_amount NUMERIC(10,2) NOT NULL DEFAULT 0,
  delivery_fee NUMERIC(10,2) NOT NULL DEFAULT 0,
  applied_offers JSONB,
  rider_id UUID,
  rider_phone TEXT,
  rider_earning NUMERIC(10,2) NOT NULL DEFAULT 0,
  batch_id UUID,
  batch_index INTEGER,
  accepted_at TIMESTAMPTZ,
  prep_deadline TIMESTAMPTZ,
  food_ready_at TIMESTAMPTZ,
  manual_dispatch BOOLEAN DEFAULT false,
  manual_dispatch_note TEXT,
  rider_accepted_at TIMESTAMPTZ,
  delivery_coordinates JSONB,
  delivered_at TIMESTAMPTZ,
  refund_status TEXT NOT NULL DEFAULT 'none',
  tracking_url TEXT,
  razorpay_order_id TEXT,
  razorpay_payment_id TEXT,
  cancelled_by TEXT,
  cancel_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  deleted_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID REFERENCES public.orders(id) ON DELETE CASCADE,
  menu_item_id UUID,
  price_at_order NUMERIC(10,2),
  quantity INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.menu_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL DEFAULT '',
  price NUMERIC(10,2) NOT NULL DEFAULT 0,
  is_available BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT,
  phone TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.app_settings (
  id TEXT PRIMARY KEY,
  resto_lat DOUBLE PRECISION,
  resto_lng DOUBLE PRECISION,
  delivery_enabled BOOLEAN NOT NULL DEFAULT true,
  max_delivery_radius NUMERIC
);

-- HUNT-021: stub tables referenced only by RLS policies (never created by any
-- migration; present out-of-band on the live DB). Minimal shape keeps
-- ENABLE RLS + policy DDL replay-safe.
CREATE TABLE IF NOT EXISTS public.addon_groups (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS public.addon_items (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS public.attributes (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS public.delivery_assignments (id UUID PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE IF NOT EXISTS public.items (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS public.variations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS public.restaurants (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS public.taxes (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL DEFAULT '');
