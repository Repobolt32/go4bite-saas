-- P14: new tables/sequences must be deny-by-default for client roles.
-- 20260918000002 granted SELECT on every future table to anon/authenticated.
-- That turns any future table created without RLS into a world-readable leak.
-- Existing catalog grants are explicit per table/migration; remove only the
-- default ACL inheritance.

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE SELECT ON TABLES FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE USAGE, SELECT ON SEQUENCES FROM anon, authenticated;
