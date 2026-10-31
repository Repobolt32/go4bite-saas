-- 2026-10-04 onboarding tooling, task 2: owner self-service password change.
-- Single row (id = 'owner') holding a bcrypt hash of the admin login password.
-- RLS enabled with NO policies: anon/authenticated get zero row access;
-- service_role (supabaseAdmin) bypasses RLS. Restaurant-neutral on purpose.
CREATE TABLE IF NOT EXISTS public.owner_credentials (
  id TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.owner_credentials ENABLE ROW LEVEL SECURITY;
