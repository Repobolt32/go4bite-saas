-- function EXECUTE grants (fresh project had none; revoke delta stripped everyone incl. service_role)
-- app calls all RPCs via service_role; anon stays locked out per 20260913000000 lockdown
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;

-- keep the same grant for functions created later (db push runs as postgres)
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO service_role;
