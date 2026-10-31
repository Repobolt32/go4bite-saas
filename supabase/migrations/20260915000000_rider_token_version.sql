-- BUG-011 (rider session lifecycle): token_version epoch for session revocation.
-- resetRiderPassword / toggleRiderStatus(deactivate) / logoutRider bump this column;
-- verifyRiderToken rejects any JWT whose embedded token_version lags the DB value,
-- so pre-change 7-day JWTs fail immediately (no residual validity).

ALTER TABLE public.riders
  ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0;
