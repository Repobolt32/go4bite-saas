-- VC-5.2 follow-up: legacy manual-dispatch orders can sit in out_for_delivery
-- with pickup_otp_verified_at NULL. deliver_order refuses them forever, so the
-- rider sees "Order not found or delivery proof missing" and the order can
-- never be completed (earnings/COD settlement included).
--
-- 1) Backfill the audited manual-dispatch handovers only: manual_dispatch =
--    true is the explicit owner bypass (ownerActions dispatchOrder riderless
--    branch, markArrivedAtRestaurant and the pre-R-7 owner dispatch all set
--    it). Rows without that flag stay untouched — they are either already
--    delivered or need manual inspection.
-- 2) Enforce the invariant on every future INSERT/UPDATE. NOT VALID keeps any
--    pre-existing non-manual offender from blocking the migration while still
--    rejecting new proof-less out_for_delivery writes.
--
-- Restaurant-neutral: no per-restaurant values.

UPDATE public.orders
SET pickup_otp_verified_at = COALESCE(rider_started_at, awaiting_pickup_otp_at, NOW()),
    manual_dispatch_note = COALESCE(
      manual_dispatch_note,
      'Backfill: legacy manual-dispatch handover recorded'
    )
WHERE order_status = 'out_for_delivery'
  AND pickup_otp_verified_at IS NULL
  AND manual_dispatch = true;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'orders_out_for_delivery_requires_proof'
      AND conrelid = 'public.orders'::regclass
  ) THEN
    ALTER TABLE public.orders
      ADD CONSTRAINT orders_out_for_delivery_requires_proof
      CHECK (
        order_status IS DISTINCT FROM 'out_for_delivery'
        OR pickup_otp_verified_at IS NOT NULL
      )
      NOT VALID;
  END IF;
END $$;
