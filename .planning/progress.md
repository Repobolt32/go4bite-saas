# Go4bite — Progress

**Last updated:** 2026-07-30
**Stack:** Next.js 16 + React 19 + TypeScript + Supabase (Postgres + Auth + RLS) + Tailwind v4 + Razorpay + Electron/Capacitor

---

## Build Status

| Check | Status |
|-------|--------|
| `npm run build` | ✅ passing |
| `npm run test` | ✅ passing |
| `npm run lint` | ✅ passing |

---

## What's Built

### Customer
- Menu browsing with category tabs, skeleton loading
- Cart (floating cart, quantity controls, veg/non-veg filter)
- Checkout: Cash on Delivery + Razorpay online payment
- Order tracking (live status, rider location, ETA)
- Public order lookup by phone

### Admin
- Orders dashboard (accept, mark ready, dispatch, refund)
- Cancelled orders view
- Menu editor (add/edit/delete items, image upload, availability toggle, pricing)
- Offers CRUD (percentage/flat, validity, min order, active toggle)
- Reports (daily summary)
- Rider management (create, toggle status, reset password)
- Settlement system (settle weekly payout per rider, history with search)

### Rider
- Login (phone + password, session token auth)
- Order broadcast (accept/decline incoming orders)
- Delivery flow (accepted → start riding → delivered)
- Location tracking (real-time GPS updates)
- Earnings view (today, weekly chart, bonus progress)
- 24-hour delivery history

### Infrastructure
- Razorpay webhooks (payment capture, refund)
- Distance calculation (Google Maps API)
- Rate limiting
- Auth: admin password + JWT, rider session tokens
- RLS policies on all tables

---

## In Progress

- Rider settlement UI verification (DB + types + actions done)

---

## Source of Truth

| What | Where |
|------|-------|
| Business logic | `src/app/actions/` (13 files, 66 exported functions) |
| Data model | `supabase/migrations/` (24 migrations) |
| Shared types | `src/types/database.types.ts` |
| Infra glue | `src/lib/` (auth, pricing, distance, supabase, etc.) |
| Active design/spec | `.planning/active/` (DESIGN.md, IMPL-PLAN.md) |
| Historical (stale) | `.planning/*.md` — old plans, no longer active |

---

## Testing

| Type | Coverage |
|------|----------|
| Unit | pricing, rateLimit, validation, distance, menuValidation, useCart, MenuItemCard, OrderTracker |
| Unit (rider) | BonusProgress, DeliveryConfirmationModal, EarningsView, HistoryView, OrderBroadcast, TerminalView, WeeklyChart |
| Integration | COD flow, DB operations |
| E2E | COD happy path, COD cancel window |
| **Gaps** | offerActions, settlementActions, riderActions, adminActions, ownerActions — no tests |

---

## Known Issues

<!-- Add known bugs or blockers here -->
