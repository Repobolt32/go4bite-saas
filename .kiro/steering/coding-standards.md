---
inclusion: always
---
# Coding Standards

## Domain Conventions
- Money is in rupees as integers/numbers in `lib/pricing.ts` (not paise) — follow existing convention in that file, don't silently switch units.
- Distance in km (float), rounded with `Math.ceil` for billing calculations — see `pricing.ts` for the exact rounding rule per charge type.
- Phone numbers: check the field's existing format before assuming E.164 — `NEXT_PUBLIC_RESTO_PHONE` in `.env.example` is stored with a `+` and spaces; DB fields may differ. Verify against `database.types.ts` before writing validation.

## Path Alias
- `@/*` maps to `./src/*` (see `tsconfig.json`). Always use alias imports, never relative `../../../`.

## Imports — Supabase
This project does NOT use a `@/lib/supabase/server` + `@/lib/supabase/client` split. It uses two flat clients:
- `@/lib/supabase` → anon key client, respects RLS. Use for anything that should be scoped by policy.
- `@/lib/supabaseAdmin` → service-role client, **bypasses RLS**. Use only in Server Actions/API routes that have already authorized the caller (admin/rider/customer session check first).

## Validation
- Zod is not currently a dependency — validation in this repo is hand-rolled (see `src/lib/validation.ts`, `src/lib/menuValidation.ts`). Follow that pattern (explicit functions returning booleans or throwing descriptive errors) rather than introducing Zod as a new dependency unless the user asks for it.
- Validate all Server Action inputs server-side even if the client already validated.

## Auth
- Three separate JWT session types via `jose`, all in `src/lib/auth.ts`: `admin_session`, `rider_session`, `customer_session` cookies.
- `verifyAdminSession`, `verifyRiderSession`, `verifyRiderToken` (header/token-based, no cookie), `verifyCustomerSession`.
- `JWT_SECRET` env var is required — code throws at import time if missing. Do not add fallback/default secrets.
- Public routes: customer menu (`/`), checkout, `/track`, `/track/[phone]`, `/admin/login`, `/rider/login`. Everything else under `/admin` and `/rider/dashboard` requires session verification in the Server Action or layout.

## TypeScript
- Strict mode is on (`tsconfig.json`). No `any`.
- `src/tests/**`, `*.test.ts(x)`, `*.spec.ts` are excluded from the main tsconfig — they get type-checked via Vitest/Playwright's own tsconfig handling, not `tsc --noEmit` on the main project.
- No premature abstractions — this codebase favors direct, flat Server Action functions over service-layer indirection.
- No comments unless explicitly asked (existing files have some JSDoc on `lib/validation.ts` — match surrounding file style, don't remove existing comments needlessly).

## Security
- Never commit secrets. `.env` exists locally (gitignored) — reference `.env.example` for required keys, never read/print actual `.env` values.
- RLS policy required on every new table — follow the pattern in `20260616000000_security_and_performance.sql` (service-role full access policy + scoped read/write policy for the relevant session type).
- `razorpay.ts` and `auth.ts` require explicit approval before changes (see `AGENTS.md`).

## UI / Theme
- Tailwind v4 with CSS-based theme tokens in `src/app/globals.css` `@theme` block.
- Two palettes coexist: a Rose/Emerald "primary/accent" set and a dark "Zomato-style" `z-*` token set (`z-bg`, `z-surface`, `z-red`, `z-gold`, etc.) — check which surface (customer-facing vs admin/owner dashboard) before picking a palette; don't mix them in one component.
- Fonts: `--font-inter` (sans, via `next/font`), Fira Code (mono, loaded via Google Fonts `@import`).
- Custom utility classes already exist for common patterns: `.flat-panel`, `.flat-card`, `.bento-card`, `.btn-strong`, `.hide-scrollbar` — reuse these instead of re-writing equivalent Tailwind utility strings.
