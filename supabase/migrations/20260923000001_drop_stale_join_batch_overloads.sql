-- 20260923000001: corrective follow-up to 20260923000000_batch_delay_gate.sql.
-- The original migration's 11-arg DROP listed only 10 argument types (missing
-- one NUMERIC before the trailing TEXT), so IF EXISTS matched nothing. The
-- stale geometry-gate overloads survived on databases that already ran
-- 20260923000000 and retained PUBLIC/anon/authenticated EXECUTE — anon could
-- still call the ungated join RPCs. Drop them with the correct identity
-- arguments (uuid×4, text, jsonb, numeric×4, text).

DROP FUNCTION IF EXISTS public.join_batch(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT);
DROP FUNCTION IF EXISTS public.join_batch_held_pair(UUID, UUID, UUID, UUID, TEXT, JSONB, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT);
