-- WEB-012: acknowledged-but-orphaned webhook events must keep their reason in
-- the ledger. Previously finalize discarded p_last_error for processed rows.
CREATE OR REPLACE FUNCTION public.finalize_webhook_event(
  p_event_id TEXT, p_status TEXT, p_last_error TEXT DEFAULT NULL
) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('processed','failed') THEN RETURN FALSE; END IF;
  UPDATE public.webhook_events
     SET status = p_status,
         processed_at = CASE WHEN p_status = 'processed' THEN now() ELSE processed_at END,
         last_error   = left(p_last_error, 500),
         updated_at   = now()
   WHERE event_id = p_event_id AND status IN ('processing','failed');
  RETURN FOUND;
END; $$;

REVOKE ALL ON FUNCTION public.finalize_webhook_event(TEXT,TEXT,TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_webhook_event(TEXT,TEXT,TEXT) TO service_role;
