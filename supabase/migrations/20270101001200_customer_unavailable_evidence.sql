-- Ticket #216: customer-unavailable evidence, owner review and retention.
--
-- Additive, restaurant-neutral. Builds on the #214 single authority
-- order_unreachable_reports row (no parallel case table):
--   * private storage bucket customer-unavailable-evidence (no public policy);
--   * tenant-prefixed evidence keys {restaurant_id}/customer-unavailable/...
--   * evidence_uploaded_by audit column;
--   * tenant-scoped RPCs attach_customer_unavailable_evidence,
--     list_expired_customer_unavailable_evidence,
--     mark_customer_unavailable_evidence_purged and
--     set_customer_unavailable_dispute.

-- ---------------------------------------------------------------------------
-- 1. Private evidence bucket. No storage.objects policy is created: only the
--    service role reads/writes evidence; clients get 60s signed URLs minted
--    server-side after an ownership check.
-- ---------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public)
VALUES ('customer-unavailable-evidence', 'customer-unavailable-evidence', false)
ON CONFLICT (id) DO UPDATE SET public = false;

-- ---------------------------------------------------------------------------
-- 2. Evidence metadata columns (existing #214 columns are extended).
-- ---------------------------------------------------------------------------
ALTER TABLE public.order_unreachable_reports
  ADD COLUMN IF NOT EXISTS evidence_uploaded_by UUID REFERENCES public.riders(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'order_unreachable_reports_evidence_size_bytes_check'
  ) THEN
    ALTER TABLE public.order_unreachable_reports
      ADD CONSTRAINT order_unreachable_reports_evidence_size_bytes_check
      CHECK (evidence_size_bytes IS NULL OR (evidence_size_bytes > 0 AND evidence_size_bytes <= 10485760));
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_order_unreachable_reports_evidence_retention
  ON public.order_unreachable_reports (restaurant_id, resolved_at)
  WHERE evidence_object_path IS NOT NULL AND evidence_purged_at IS NULL;

-- ---------------------------------------------------------------------------
-- 3. attach_customer_unavailable_evidence — attach metadata after the DB-clock
--    wait elapsed for the rider's active case. Storage bytes/size/signature
--    validation happens in the upload server action before the object write;
--    this RPC re-validates tenant, ownership, wait, type, size and path prefix.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.attach_customer_unavailable_evidence(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_rider_id UUID,
  p_object_path TEXT,
  p_content_type TEXT,
  p_size BIGINT
) RETURNS TABLE (
  result TEXT,
  reason TEXT,
  case_id UUID,
  evidence_object_path TEXT,
  evidence_content_type TEXT,
  evidence_size_bytes BIGINT,
  evidence_uploaded_at TIMESTAMPTZ,
  wait_expires_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_case public.order_unreachable_reports%ROWTYPE;
  v_prefix TEXT;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'attach_customer_unavailable_evidence: p_restaurant_id is required';
  END IF;

  SELECT * INTO v_order
    FROM public.orders o
   WHERE o.id = p_order_id
     AND o.restaurant_id = p_restaurant_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_found'::TEXT, NULL::UUID, NULL::TEXT,
                        NULL::TEXT, NULL::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_order.rider_id IS DISTINCT FROM p_rider_id
     OR NOT EXISTS (
       SELECT 1 FROM public.rider_memberships m
        WHERE m.rider_id = p_rider_id
          AND m.restaurant_id = p_restaurant_id
          AND m.status = 'active'
     ) THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_assigned'::TEXT, NULL::UUID, NULL::TEXT,
                        NULL::TEXT, NULL::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_order.order_status IS DISTINCT FROM 'out_for_delivery' THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'order_not_active'::TEXT, NULL::UUID, NULL::TEXT,
                        NULL::TEXT, NULL::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  SELECT r.*
    INTO v_case
    FROM public.order_unreachable_reports r
   WHERE r.order_id = p_order_id
     AND r.restaurant_id = p_restaurant_id
     AND r.wait_started_at IS NOT NULL
   ORDER BY r.created_at DESC
   LIMIT 1
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'no_case'::TEXT, NULL::UUID, NULL::TEXT,
                        NULL::TEXT, NULL::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF v_case.rider_id IS DISTINCT FROM p_rider_id THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_assigned'::TEXT, v_case.id, NULL::TEXT,
                        NULL::TEXT, NULL::BIGINT, NULL::TIMESTAMPTZ, v_case.wait_expires_at;
    RETURN;
  END IF;

  IF v_case.status IS DISTINCT FROM 'open' OR v_case.declared_at IS NOT NULL THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'case_not_active'::TEXT, v_case.id, NULL::TEXT,
                        NULL::TEXT, NULL::BIGINT, NULL::TIMESTAMPTZ, v_case.wait_expires_at;
    RETURN;
  END IF;

  IF now() < v_case.wait_expires_at THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'wait_not_elapsed'::TEXT, v_case.id, NULL::TEXT,
                        NULL::TEXT, NULL::BIGINT, NULL::TIMESTAMPTZ, v_case.wait_expires_at;
    RETURN;
  END IF;

  IF p_content_type IS NULL
     OR p_content_type NOT IN ('image/jpeg', 'image/png', 'image/webp', 'image/avif') THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'invalid_type'::TEXT, v_case.id, NULL::TEXT,
                        NULL::TEXT, NULL::BIGINT, NULL::TIMESTAMPTZ, v_case.wait_expires_at;
    RETURN;
  END IF;

  IF p_size IS NULL OR p_size <= 0 OR p_size > 10485760 THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'invalid_size'::TEXT, v_case.id, NULL::TEXT,
                        NULL::TEXT, NULL::BIGINT, NULL::TIMESTAMPTZ, v_case.wait_expires_at;
    RETURN;
  END IF;

  v_prefix := p_restaurant_id::TEXT || '/customer-unavailable/' || p_order_id::TEXT
              || '/' || v_case.id::TEXT || '/';
  IF p_object_path IS NULL
     OR p_object_path !~ ('^' || v_prefix || 'evidence(-[A-Za-z0-9_-]+)?\.(jpg|jpeg|png|webp|avif)$')
     OR position('..' IN p_object_path) > 0 THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'invalid_path'::TEXT, v_case.id, NULL::TEXT,
                        NULL::TEXT, NULL::BIGINT, NULL::TIMESTAMPTZ, v_case.wait_expires_at;
    RETURN;
  END IF;

  UPDATE public.order_unreachable_reports r
     SET evidence_object_path = p_object_path,
         evidence_content_type = p_content_type,
         evidence_size_bytes = p_size,
         evidence_uploaded_at = now(),
         evidence_uploaded_by = p_rider_id,
         evidence_purged_at = NULL,
         updated_at = now()
   WHERE r.id = v_case.id
     AND r.restaurant_id = p_restaurant_id
   RETURNING r.* INTO v_case;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_found'::TEXT, v_case.id, NULL::TEXT,
                        NULL::TEXT, NULL::BIGINT, NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  RETURN QUERY SELECT
    'attached'::TEXT,
    NULL::TEXT,
    v_case.id,
    v_case.evidence_object_path,
    v_case.evidence_content_type,
    v_case.evidence_size_bytes,
    v_case.evidence_uploaded_at,
    v_case.wait_expires_at;
END;
$$;

ALTER FUNCTION public.attach_customer_unavailable_evidence(UUID, UUID, UUID, TEXT, TEXT, BIGINT)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.attach_customer_unavailable_evidence(UUID, UUID, UUID, TEXT, TEXT, BIGINT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attach_customer_unavailable_evidence(UUID, UUID, UUID, TEXT, TEXT, BIGINT)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 4. list_expired_customer_unavailable_evidence — DB-clock retention eligibility:
--    resolved/closed, not disputed open, >=7 days since resolution or since the
--    dispute was closed. Always tenant-scoped.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.list_expired_customer_unavailable_evidence(
  p_restaurant_id UUID,
  p_limit INTEGER DEFAULT 50
) RETURNS TABLE (
  case_id UUID,
  order_id UUID,
  evidence_object_path TEXT,
  resolved_at TIMESTAMPTZ,
  dispute_closed_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'list_expired_customer_unavailable_evidence: p_restaurant_id is required';
  END IF;

  RETURN QUERY
  SELECT r.id,
         r.order_id,
         r.evidence_object_path,
         r.resolved_at,
         r.dispute_closed_at
    FROM public.order_unreachable_reports r
   WHERE r.restaurant_id = p_restaurant_id
     AND r.evidence_object_path IS NOT NULL
     AND r.evidence_purged_at IS NULL
     AND r.wait_started_at IS NOT NULL
     AND r.status <> 'open'
     AND r.resolved_at IS NOT NULL
     AND r.dispute_status <> 'open'
     AND now() >= COALESCE(r.dispute_closed_at, r.resolved_at) + INTERVAL '7 days'
   ORDER BY r.resolved_at ASC
   LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 50), 200));
END;
$$;

ALTER FUNCTION public.list_expired_customer_unavailable_evidence(UUID, INTEGER)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.list_expired_customer_unavailable_evidence(UUID, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_expired_customer_unavailable_evidence(UUID, INTEGER)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 5. mark_customer_unavailable_evidence_purged — clear the DB reference only
--    when the case is still eligible (a dispute opened after listing wins)
--    and the stored path still matches the object we removed.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mark_customer_unavailable_evidence_purged(
  p_restaurant_id UUID,
  p_case_id UUID,
  p_expected_path TEXT
) RETURNS TABLE (purged BOOLEAN)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_updated INTEGER;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'mark_customer_unavailable_evidence_purged: p_restaurant_id is required';
  END IF;

  UPDATE public.order_unreachable_reports r
     SET evidence_object_path = NULL,
         evidence_purged_at = now(),
         updated_at = now()
   WHERE r.id = p_case_id
     AND r.restaurant_id = p_restaurant_id
     AND r.evidence_object_path = p_expected_path
     AND r.evidence_purged_at IS NULL
     AND r.wait_started_at IS NOT NULL
     AND r.status <> 'open'
     AND r.resolved_at IS NOT NULL
     AND r.dispute_status <> 'open'
     AND now() >= COALESCE(r.dispute_closed_at, r.resolved_at) + INTERVAL '7 days';

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN QUERY SELECT (v_updated > 0);
END;
$$;

ALTER FUNCTION public.mark_customer_unavailable_evidence_purged(UUID, UUID, TEXT)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.mark_customer_unavailable_evidence_purged(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_customer_unavailable_evidence_purged(UUID, UUID, TEXT)
  TO service_role;

-- ---------------------------------------------------------------------------
-- 6. set_customer_unavailable_dispute — owner dispute controls for the latest
--    wait case on the order. Opening pauses the retention clock; closing
--    restarts the 7-day clock from dispute_closed_at.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_customer_unavailable_dispute(
  p_restaurant_id UUID,
  p_order_id UUID,
  p_open BOOLEAN
) RETURNS TABLE (
  result TEXT,
  reason TEXT,
  case_id UUID,
  dispute_status TEXT,
  dispute_opened_at TIMESTAMPTZ,
  dispute_closed_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_case public.order_unreachable_reports%ROWTYPE;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'set_customer_unavailable_dispute: p_restaurant_id is required';
  END IF;

  SELECT r.*
    INTO v_case
    FROM public.order_unreachable_reports r
   WHERE r.order_id = p_order_id
     AND r.restaurant_id = p_restaurant_id
     AND r.wait_started_at IS NOT NULL
   ORDER BY r.created_at DESC
   LIMIT 1
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'not_found'::TEXT, NULL::UUID, NULL::TEXT,
                        NULL::TIMESTAMPTZ, NULL::TIMESTAMPTZ;
    RETURN;
  END IF;

  IF p_open IS TRUE THEN
    IF v_case.dispute_status = 'open' THEN
      RETURN QUERY SELECT 'existing'::TEXT, NULL::TEXT, v_case.id, v_case.dispute_status,
                          v_case.dispute_opened_at, v_case.dispute_closed_at;
      RETURN;
    END IF;

    UPDATE public.order_unreachable_reports r
       SET dispute_status = 'open',
           dispute_opened_at = now(),
           dispute_closed_at = NULL,
           updated_at = now()
     WHERE r.id = v_case.id
       AND r.restaurant_id = p_restaurant_id
     RETURNING r.* INTO v_case;

    RETURN QUERY SELECT 'opened'::TEXT, NULL::TEXT, v_case.id, v_case.dispute_status,
                        v_case.dispute_opened_at, v_case.dispute_closed_at;
    RETURN;
  END IF;

  IF v_case.dispute_status = 'closed' THEN
    RETURN QUERY SELECT 'existing'::TEXT, NULL::TEXT, v_case.id, v_case.dispute_status,
                        v_case.dispute_opened_at, v_case.dispute_closed_at;
    RETURN;
  END IF;

  IF v_case.dispute_status <> 'open' THEN
    RETURN QUERY SELECT 'refused'::TEXT, 'dispute_not_open'::TEXT, v_case.id, v_case.dispute_status,
                        v_case.dispute_opened_at, v_case.dispute_closed_at;
    RETURN;
  END IF;

  UPDATE public.order_unreachable_reports r
     SET dispute_status = 'closed',
         dispute_closed_at = now(),
         updated_at = now()
   WHERE r.id = v_case.id
     AND r.restaurant_id = p_restaurant_id
   RETURNING r.* INTO v_case;

  RETURN QUERY SELECT 'closed'::TEXT, NULL::TEXT, v_case.id, v_case.dispute_status,
                      v_case.dispute_opened_at, v_case.dispute_closed_at;
END;
$$;

ALTER FUNCTION public.set_customer_unavailable_dispute(UUID, UUID, BOOLEAN)
  SET search_path = public, pg_temp;
REVOKE ALL ON FUNCTION public.set_customer_unavailable_dispute(UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_customer_unavailable_dispute(UUID, UUID, BOOLEAN)
  TO service_role;
