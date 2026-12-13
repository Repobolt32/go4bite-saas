-- S4-08: per-tenant Razorpay webhook replay ledger.
--
-- The Razorpay route now resolves its tenant from the request's URL path, so
-- the replay ledger must be keyed per tenant. The same provider event id can be
-- delivered to two restaurants independently, and a redelivery at one
-- restaurant must not suppress the other's event.
--
-- `webhook_events` gains `restaurant_id`; the primary key becomes
-- `(restaurant_id, event_id)`, and both ledger RPCs take `p_restaurant_id`
-- first. The legacy tenant-less overloads are dropped after the replacements
-- exist.
--
-- Non-destructive: the ledger is a replay cache, not money state. If it still
-- contains rows this migration raises an actionable exception instead of
-- deleting rows or guessing a tenant. Drain/truncate the legacy ledger and
-- re-run (providers redeliver unacknowledged events).

DO $$
DECLARE
  v_rows BIGINT;
BEGIN
  IF to_regclass('public.webhook_events') IS NULL THEN
    RAISE EXCEPTION
      'public.webhook_events is missing; apply 20261020000000_webhook_event_ledger.sql first';
  END IF;

  EXECUTE 'SELECT count(*) FROM public.webhook_events' INTO v_rows;
  IF v_rows > 0 THEN
    RAISE EXCEPTION
      'public.webhook_events has % rows; the tenant ledger swap refuses to delete rows or guess a tenant. Drain or truncate the legacy replay ledger, then re-run this migration.',
      v_rows;
  END IF;
END;
$$;

ALTER TABLE public.webhook_events
  ADD COLUMN IF NOT EXISTS restaurant_id UUID;

-- The guard above proves the table is empty, so NOT NULL is safe.
ALTER TABLE public.webhook_events
  ALTER COLUMN restaurant_id SET NOT NULL;

ALTER TABLE public.webhook_events
  DROP CONSTRAINT IF EXISTS webhook_events_pkey;

ALTER TABLE public.webhook_events
  ADD CONSTRAINT webhook_events_pkey PRIMARY KEY (restaurant_id, event_id);

ALTER TABLE public.webhook_events
  ADD CONSTRAINT webhook_events_restaurant_id_fkey
  FOREIGN KEY (restaurant_id) REFERENCES public.restaurants(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_webhook_events_tenant_received_at
  ON public.webhook_events (restaurant_id, received_at);

-- Retire the tenant-less ledger RPCs. The 2-argument claim overload was already
-- dropped by 20261101000001; the 3-argument variants are dropped here.
DROP FUNCTION IF EXISTS public.claim_webhook_event(TEXT, TEXT);
DROP FUNCTION IF EXISTS public.claim_webhook_event(TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.finalize_webhook_event(TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.claim_webhook_event(
  p_restaurant_id UUID,
  p_event_id TEXT,
  p_event_type TEXT,
  p_payload JSONB DEFAULT NULL
) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_status TEXT;
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'claim_webhook_event: p_restaurant_id is required';
  END IF;

  IF p_event_id IS NULL OR length(p_event_id) = 0 THEN RETURN 'claimed'; END IF;

  UPDATE public.webhook_events
     SET status = 'processing', attempts = attempts + 1, updated_at = now(), last_error = NULL
   WHERE restaurant_id = p_restaurant_id
     AND event_id = p_event_id
     AND (status = 'failed'
          OR (status = 'processing' AND updated_at < now() - interval '10 minutes'));
  IF FOUND THEN RETURN 'reclaim'; END IF;

  INSERT INTO public.webhook_events (restaurant_id, event_id, event_type, payload, status)
       VALUES (p_restaurant_id, p_event_id, p_event_type, p_payload, 'processing')
       ON CONFLICT (restaurant_id, event_id) DO NOTHING;
  IF FOUND THEN RETURN 'claimed'; END IF;

  SELECT status INTO v_status
    FROM public.webhook_events
   WHERE restaurant_id = p_restaurant_id AND event_id = p_event_id;
  RETURN CASE v_status WHEN 'processed' THEN 'duplicate' ELSE 'in_flight' END;
END; $$;

CREATE OR REPLACE FUNCTION public.finalize_webhook_event(
  p_restaurant_id UUID,
  p_event_id TEXT,
  p_status TEXT,
  p_last_error TEXT DEFAULT NULL
) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_restaurant_id IS NULL THEN
    RAISE EXCEPTION 'finalize_webhook_event: p_restaurant_id is required';
  END IF;
  IF p_status IS NULL OR p_status NOT IN ('processed','failed') THEN RETURN FALSE; END IF;

  UPDATE public.webhook_events
     SET status = p_status,
         processed_at = CASE WHEN p_status = 'processed' THEN now() ELSE processed_at END,
         last_error   = left(p_last_error, 500),
         updated_at   = now()
   WHERE restaurant_id = p_restaurant_id
     AND event_id = p_event_id
     AND status IN ('processing','failed');
  RETURN FOUND;
END; $$;

REVOKE ALL ON FUNCTION public.claim_webhook_event(UUID, TEXT, TEXT, JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_webhook_event(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_webhook_event(UUID, TEXT, TEXT, JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_webhook_event(UUID, TEXT, TEXT, TEXT) TO service_role;
