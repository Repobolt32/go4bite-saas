-- I-2: webhook ledger must not permanently drop failed events.
ALTER TABLE public.webhook_events
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'processed'
    CHECK (status IN ('processing','processed','failed')),
  ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS last_error TEXT,
  ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS payload JSONB;

CREATE INDEX IF NOT EXISTS idx_webhook_events_stage
  ON public.webhook_events (status, updated_at);

DROP FUNCTION IF EXISTS public.claim_webhook_event(TEXT,TEXT);

CREATE OR REPLACE FUNCTION public.claim_webhook_event(
  p_event_id TEXT, p_event_type TEXT, p_payload JSONB DEFAULT NULL
) RETURNS TEXT
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_status TEXT;
BEGIN
  IF p_event_id IS NULL OR length(p_event_id) = 0 THEN RETURN 'claimed'; END IF;

  UPDATE public.webhook_events
     SET status = 'processing', attempts = attempts + 1, updated_at = now(), last_error = NULL
   WHERE event_id = p_event_id
     AND (status = 'failed'
          OR (status = 'processing' AND updated_at < now() - interval '10 minutes'));
  IF FOUND THEN RETURN 'reclaim'; END IF;

  INSERT INTO public.webhook_events (event_id, event_type, payload, status)
       VALUES (p_event_id, p_event_type, p_payload, 'processing')
       ON CONFLICT (event_id) DO NOTHING;
  IF FOUND THEN RETURN 'claimed'; END IF;

  SELECT status INTO v_status FROM public.webhook_events WHERE event_id = p_event_id;
  RETURN CASE v_status WHEN 'processed' THEN 'duplicate' ELSE 'in_flight' END;
END; $$;

CREATE OR REPLACE FUNCTION public.finalize_webhook_event(
  p_event_id TEXT, p_status TEXT, p_last_error TEXT DEFAULT NULL
) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('processed','failed') THEN RETURN FALSE; END IF;
  UPDATE public.webhook_events
     SET status = p_status,
         processed_at = CASE WHEN p_status = 'processed' THEN now() ELSE processed_at END,
         last_error   = CASE WHEN p_status = 'failed' THEN left(p_last_error, 500) ELSE NULL END,
         updated_at   = now()
   WHERE event_id = p_event_id AND status IN ('processing','failed');
  RETURN FOUND;
END; $$;

REVOKE ALL ON FUNCTION public.claim_webhook_event(TEXT,TEXT,JSONB) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_webhook_event(TEXT,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_webhook_event(TEXT,TEXT,JSONB) TO service_role;
GRANT EXECUTE ON FUNCTION public.finalize_webhook_event(TEXT,TEXT,TEXT) TO service_role;
