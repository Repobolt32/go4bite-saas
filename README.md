# go4bite — Multi-Tenant Restaurant SaaS

One codebase, one deployment, one shared Supabase database. Each restaurant is
served at `/<slug>` (storefront), `/<slug>/admin` (owner dashboard), and
`/<slug>/rider` (rider surface). Tenant identity comes from the URL path via
`src/proxy.ts` and `src/lib/tenant.ts`; tenant-table access goes through
`src/lib/tenantDb.ts`.

Status: P1 tenant foundation is implemented (M1-M3, proxy slug rewrite, tenant
libs, tenant-scoped menu read, `toggleCategoryActive`, tenant-scoping static
gate, A-vs-B integration suite), and common source work through `85e9e30`
(Wave 1 `v0.2.0` + Wave 2 security/integration batch) has been merged and
adapted per-tenant with regenerated DB types (`npm run db:types`). P2+ (order
graph M4, rider memberships M5, accounts/auth M6-M7, RLS/NOT NULL lockdown
M8-M9) resumes on the merged schema in `.scratch/multi-tenant-saas/spec.md`.

Clone-per-restaurant is legacy and is not the target architecture.
