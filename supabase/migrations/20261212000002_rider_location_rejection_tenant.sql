-- S2-11: tenant-scoped rider location, push filtering, and offer rejections.
--
-- `rider_locations` and `rider_offer_rejections` gain a tenant column so a row
-- records which restaurant the rider was serving. Legacy rows on a single
-- restaurant database are backfilled unambiguously; rows on a multi-tenant
-- database stay NULL (guessing a tenant would violate A-vs-B isolation).
--
-- The location writer RPC becomes tenant-aware: it asserts the rider's active
-- membership at p_restaurant_id, writes restaurant_id on the location row, and
-- stamps only that tenant's active orders. The old signature is revoked so no
-- caller can write an unscoped location row.
--
-- Additive and restaurant-neutral: nullable columns, indexes, a guarded FK,
-- and a new function signature. No data rewrite, table/column removal, or DROP.

-- ---------------------------------------------------------------------------
-- 1. Tenant columns.
-- ---------------------------------------------------------------------------
ALTER TABLE public.rider_locations
  ADD COLUMN IF NOT EXISTS restaurant_id UUID;

ALTER TABLE public.rider_offer_rejections
  ADD COLUMN IF NOT EXISTS restaurant_id UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'rider_locations_restaurant_id_fkey'
      AND conrelid = 'public.rider_locations'::regclass
  ) THEN
    ALTER TABLE public.rider_locations
      ADD CONSTRAINT rider_locations_restaurant_id_fkey
      FOREIGN KEY (restaurant_id)
      REFERENCES public.restaurants(id)
      ON DELETE SET NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'rider_offer_rejections_restaurant_id_fkey'
      AND conrelid = 'public.rider_offer_rejections'::regclass
  ) THEN
    ALTER TABLE public.rider_offer_rejections
      ADD CONSTRAINT rider_offer_rejections_restaurant_id_fkey
      FOREIGN KEY (restaurant_id)
      REFERENCES public.restaurants(id)
      ON DELETE SET NULL;
  END IF;
END;
$$;

-- Legacy pre-S2 rows have no tenant. Backfill only when the database is
-- unambiguously single-restaurant, exactly like the settlement and order
-- tenancy migrations.
UPDATE public.rider_locations l
SET restaurant_id = r.id
FROM (SELECT id FROM public.restaurants) r
WHERE l.restaurant_id IS NULL
  AND (SELECT count(*) FROM public.restaurants) = 1;

UPDATE public.rider_offer_rejections j
SET restaurant_id = r.id
FROM (SELECT id FROM public.restaurants) r
WHERE j.restaurant_id IS NULL
  AND (SELECT count(*) FROM public.restaurants) = 1;

CREATE INDEX IF NOT EXISTS idx_rider_locations_restaurant_created
  ON public.rider_locations (restaurant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rider_offer_rejections_restaurant_rider
  ON public.rider_offer_rejections (restaurant_id, rider_id);

-- ---------------------------------------------------------------------------
-- 2. Tenant-aware location writer. The tenant is required, the rider must be
--    an active member of it, and order stamps are restricted to the same
--    tenant as well as the rider and the out_for_delivery state.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_rider_location(
  p_restaurant_id UUID,
  p_rider_id UUID,
  p_lat DOUBLE PRECISION,
  p_lng DOUBLE PRECISION,
  p_order_stamps JSONB DEFAULT '[]'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  stamp JSONB;
  updated integer;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'record_rider_location: p_restaurant_id is required';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.rider_memberships m
    WHERE m.rider_id = p_rider_id
      AND m.restaurant_id = p_restaurant_id
      AND m.status = 'active'
  ) THEN
    RAISE EXCEPTION 'record_rider_location: no active membership for this restaurant';
  END IF;

  UPDATE public.riders
     SET current_location = jsonb_build_object('lat', p_lat, 'lng', p_lng)
   WHERE id = p_rider_id;
  GET DIAGNOSTICS updated = ROW_COUNT;
  IF updated = 0 THEN
    RAISE EXCEPTION 'Rider not found: %', p_rider_id;
  END IF;

  INSERT INTO public.rider_locations (rider_id, restaurant_id, lat, lng, location)
  VALUES (p_rider_id, p_restaurant_id, p_lat, p_lng, jsonb_build_object('lat', p_lat, 'lng', p_lng));

  FOR stamp IN SELECT value FROM jsonb_array_elements(p_order_stamps)
  LOOP
    UPDATE public.orders
       SET latest_lat = p_lat,
           latest_lng = p_lng,
           last_location_timestamp = now(),
           eta_minutes = COALESCE((stamp->>'eta_minutes')::integer, eta_minutes),
           eta_last_updated = now()
     WHERE id = (stamp->>'order_id')::uuid
       AND rider_id = p_rider_id
       AND restaurant_id = p_restaurant_id
       AND order_status = 'out_for_delivery';
  END LOOP;
END;
$$;

-- The old unscoped signature can never write without a tenant again. The new
-- signature is service-role only, matching the previous lockdown.
REVOKE ALL ON FUNCTION public.record_rider_location(UUID, DOUBLE PRECISION, DOUBLE PRECISION, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_rider_location(UUID, UUID, DOUBLE PRECISION, DOUBLE PRECISION, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_rider_location(UUID, UUID, DOUBLE PRECISION, DOUBLE PRECISION, JSONB)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Global retention sweep for offer rejections.
--
--    The old code deleted stale cooldown rows globally on every reject. Once
--    rows are tenant-scoped, a rider who never returns to a tenant would leave
--    that tenant's rows behind forever. Keep a service-role-only maintenance
--    RPC so the 24h retention still holds across tenants (and for legacy
--    NULL-tenant rows). It deletes cooldown bookkeeping only; no tenant data is
--    exposed or rewritten.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.purge_rider_offer_rejections(p_cutoff TIMESTAMPTZ)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  removed integer;
BEGIN
  IF p_cutoff IS NULL THEN
    RAISE EXCEPTION 'purge_rider_offer_rejections: p_cutoff is required';
  END IF;

  DELETE FROM public.rider_offer_rejections
  WHERE rejected_at < p_cutoff;
  GET DIAGNOSTICS removed = ROW_COUNT;
  RETURN removed;
END;
$$;

REVOKE ALL ON FUNCTION public.purge_rider_offer_rejections(TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_rider_offer_rejections(TIMESTAMPTZ)
  TO service_role;
