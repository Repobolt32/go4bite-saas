---
inclusion: always
---
# Architecture

## Stack
- Next.js 16 (App Router) + React 19 + TypeScript (strict) + Supabase (Postgres + Auth + RLS)
- Tailwind CSS v4, Razorpay (payments), Google Maps (distance/ETA)
- Package manager: npm (no pnpm/yarn lockfiles present)
- Also packaged as: Electron desktop app (`electron/`, owner dashboard) and Capacitor Android app (`android/`, rider app)

## Pattern
Monolith — Next.js Server Actions + Route Handlers, single repo, single deploy (Vercel + optional Electron/Capacitor wrappers built from the same Next.js codebase).

## Source Layout
```
src/
  app/
    actions/     Server Actions — mutations, auth, business logic (SOURCE OF TRUTH)
    admin/       Admin dashboard pages (orders, menu, offers, riders, reports, settlements)
    rider/       Rider login + dashboard pages
    checkout/    Customer checkout flow
    track/       Public order tracking by phone/order id
    api/         Route handlers: rider location ping, Razorpay webhook
  components/    React UI — admin/, owner/, rider/ subfolders + top-level customer components
  lib/           Infra glue: supabase.ts (anon/RLS client), supabaseAdmin.ts (service-role, bypasses RLS),
                 auth.ts (JWT sessions), razorpay.ts, pricing.ts, distance.ts, rateLimit.ts, offers.ts, validation.ts
  hooks/         useCart, useMenu, useBackgroundLocation
  types/         database.types.ts (generated from Supabase), orders.ts, menu.ts, payment.ts
  tests/         unit/ (mirrors src structure), integration/, e2e/
```

## Key Modules
| Module | Purpose |
|--------|---------|
| `app/actions/orderActions.ts` | Order lifecycle: create, accept, dispatch, deliver, cancel, refund |
| `app/actions/adminActions.ts` | Admin auth + dashboard mutations |
| `app/actions/riderActions.ts` | Rider auth, broadcast accept/decline, delivery flow, earnings |
| `app/actions/ownerActions.ts` | Owner dashboard (Electron app) — live orders, bell notifications |
| `app/actions/settlementActions.ts` | Weekly rider payout settlement |
| `app/actions/offerActions.ts` | Offers CRUD, discount validation |
| `app/actions/riderManagementActions.ts` | Admin: create/toggle/reset riders |
| `app/actions/trackActions.ts` | Public order tracking lookups |
| `app/actions/distanceActions.ts` | Google Maps distance/ETA calls |
| `lib/auth.ts` | JWT session verify/sign for admin, rider, customer (jose) |
| `lib/pricing.ts` | Delivery fee slabs, rider earnings, nightly bonus math |
| `lib/razorpay.ts` | Razorpay client init (requires `RAZORPAY_KEY_ID`/`SECRET` env) |
| `api/webhook/razorpay/` | Razorpay payment/refund webhook handler |
| `api/rider/location/` | Rider GPS ping endpoint |

## Data Model
Canonical schema: `supabase/migrations/` (24 migrations, applied in filename timestamp order). Key tables (see `src/types/database.types.ts` for full generated types):
- `orders` — customer order, status lifecycle, COD/Razorpay payment, soft delete, refund status, cancel/help fields
- `riders` — phone auth, online/offline, `total_settled`
- `rider_settlements` — weekly payout records (RPC: `increment_rider_settlement`)
- `menu_items` — availability, veg/non-veg, pricing
- `offers` — percentage/flat discounts, validity window, min order, active toggle
- RLS is enabled per-table with explicit policies (e.g. service-role full access + customer-scoped read on `orders`, tightened rider policies). See `20260616000000_security_and_performance.sql` for the pattern to follow when adding tables.

## Domain Pricing Rules (`src/lib/pricing.ts`)
- Delivery fee slabs (customer pays): ≤2km ₹30, ≤3km ₹35, ≤5km ₹45, beyond 5km ₹15 + ₹7/km
- Dead miles (owner pays rider): ₹2/km, ceil(distanceKm)
- Nightly bonus (owner pays rider): 6 orders → ₹100, 10 orders → ₹200

## Design Specs
- `docs/superpowers/specs/` — feature specs, read before implementing any feature
- `docs/superpowers/plans/` — slice-level implementation plans
- `.planning/active/DESIGN.md` + `.planning/active/IMPL-PLAN.md` — current active design/plan
- `.planning/*.md` (outside `active/`) — historical/stale, do not treat as current
