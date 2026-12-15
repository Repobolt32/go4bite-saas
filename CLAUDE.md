# go4bite-saas


Multi-tenant restaurant SaaS: one codebase, one Supabase database. Tenants are served at `/<slug>` (storefront), `/<slug>/admin` (owner dashboard), and `/<slug>/rider` (rider surface). Architecture spec and phase plan: `.scratch/multi-tenant-saas/spec.md`.

**Current work:** read `docs/agents/current-work.md` first — it holds the live branch, open PRs, ticket frontier, and next step. Update it at the end of each batch instead of re-deriving state from `git log` and `gh issue list`.

## Safety core

- Tenant identity comes only from the URL path (proxy-set `x-go4bite-tenant`) — never body, query, or a client-supplied header.
- All tenant-table reads/writes go through `tenantDb(tenantId)`. `supabaseAdmin` bypasses RLS; isolation = `tenantDb` + `npm run verify:static` + A-vs-B tests.
- Approval required before changing: `src/lib/razorpay.ts`, `src/lib/razorpayCredentials.ts`, `src/app/api/webhook/razorpay/**`, `src/app/actions/paymentSettingsActions.ts`, `src/lib/auth.ts`, `src/lib/jwtSecrets.ts`, `src/app/actions/authActions.ts`, `src/lib/supabaseAdmin.ts`, and tenant/auth logic in `src/proxy.ts`.
- Migrations are restaurant-neutral; no destructive migration without confirmation.
- Never delete or move files without explicit confirmation.
- Test against localhost + throwaway Supabase + Razorpay test keys; never probe a live deployment.
- Proof before `done`: `npm run lint` + `npm run typecheck` + touched tests via `npm run test -- <files>`; `npm run build` for behavior changes; `npm run verify:static` for tenant-scoping. No `fixed` claim without verification.
- Server actions return `{ success, data?, error? }`; no `any`; validate all client input server-side.

## Agent skills

### Issue tracker

GitHub Issues via the `gh` CLI — one issue per ticket. `.scratch/` holds specs and working notes, not the live ticket state. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five roles. See `docs/agents/triage-labels.md`.

### Domain docs

When present: `GLOSSARY.md` + `docs/adr/`. See `docs/agents/domain.md`.

### Disabled skills
Do not load or invoke the following external skills in this repository:
`agent-reach`, `brandkit`, `btw`, `find-skills`, `video-edit`, `video-shotcraft`, `video-talkcraft`, `video-understand`.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
