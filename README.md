# go4bite — Multi-Tenant Restaurant SaaS

One codebase, one deployment, one shared Supabase database. Each restaurant is
served at `/<slug>` (storefront), `/<slug>/admin` (owner dashboard), and
`/<slug>/rider` (rider surface). Tenant identity comes from the URL path via
`src/proxy.ts` and `src/lib/tenant.ts`; tenant-table access goes through
`src/lib/tenantDb.ts`.

Status: P1 tenant foundation is implemented (M1-M3, proxy slug rewrite, tenant
libs, tenant-scoped menu read, `toggleCategoryActive`, tenant-scoping static
gate, A-vs-B integration suite). P2+ is planned in
`docs/plans/2026-10-30-multi-tenant-saas-REPORT.md`.

Clone-per-restaurant is legacy and is not the target architecture.
