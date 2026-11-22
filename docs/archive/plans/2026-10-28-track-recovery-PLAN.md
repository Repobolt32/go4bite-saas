# /track Recovery + Session Orders — Implementation Plan

Date: 2026-10-28. Owner decision: no OTP this phase (WhatsApp OTP deferred to
Phase 2 — Meta verification + BSP + per-restaurant number design). Owner
directed: tracking must recover via phone entry when the cookie/session is lost.

## Problem (root cause)

- `createOrder` mints guest `customer_session` with `phone: ''` + signed
  `orderIds` (VC-2.5: cookie = order capability, never phone proof) —
  `src/app/actions/orderActions.ts:610-621`.
- `/track` (`src/app/track/page.tsx:8-11`) only handles `session.phone` set
  (redirect). Nothing ever issues a phone-verified session (no OTP flow), so
  **every** guest falls into "No orders to track yet" — their orderIds
  ignored. No phone input exists (GAP-4 test asserts zero inputs).
- Immediate post-order flow works only via the success-page deep link
  `/track/order/{uuid}` (bearer-capability URL, intentional per
  `docs/VERIFY-FIX-tracking-and-rider-session.md`).

## Design

### `/track` page (server) — three cases

1. Session with non-empty `phone` → redirect `/track/{phone}` (unchanged,
   future-proof).
2. Session with `orderIds.length > 0` → render recent orders server-side via
   new `getRecentOrdersForSession()`.
3. No usable session → empty state + phone form → `recoverOrdersByPhone(phone)`.

### New server actions (`src/app/actions/trackActions.ts`)

`getRecentOrdersForSession(): Promise<OrderSummary[]>`
- Session required; empty orderIds → `[]` (BUG-048 precedent).
- Query `orders` by `.in('id', orderIds)`, same select as `getOrdersByPhone`,
  limit 10, active-status-first sort. No phone parameter.

`recoverOrdersByPhone(phone): Promise<{ success, data?, error? }>`
- `isValidPhone` (10-digit) or `{ success: false, error: 'Invalid phone' }`.
- Rate limit: `rateLimit('track_recover_ip_' + ip, 5)` AND
  `rateLimit('track_recover_phone_' + phone, 3)` (existing 1-min in-memory
  limiter; per-instance enforcement accepted per BUG-003 owner decision).
- Query last 5 orders by `.eq('customer_phone', phone)` desc created_at,
  active-first sort.
- Found → re-mint `customer_session` with those orderIds (phone stays `''`,
  never `phoneVerified`), write cookie exactly like `createOrder`
  (httpOnly, secure, sameSite lax, maxAge 7d, path '/'), return orders.
- Not found → `{ success: true, data: [] }` (identical shape for unknown
  phone / rate-limited phone — no oracle).
- `logger.warn` on every successful recovery (audit trail).

### UI

- NEW `src/components/track/RecentOrdersList.tsx` (client) — order-card list
  extracted verbatim from `/track/[phone]` (framer-motion cards, status
  colors, "No Orders Found" empty state, optional `loading` skeleton prop).
- NEW `src/components/track/TrackRecoveryForm.tsx` (client) — `input[type=tel]`
  + submit; calls action; on success `router.refresh()` (cookie now present →
  case 2 renders list).
  - Prefill the input from `readCustomerCache()?.phone` (checkout already
    stores it in `localStorage resto_customer_v1`, which survives cookie loss).
    Never auto-submit — the user taps "Find my orders".
  - If both cookie and localStorage are gone (private mode / new device),
    nothing prefillable → manual entry.
  - On success, merge the phone back into `resto_customer_v1` WITHOUT
    clobbering saved name/address/lat/lng — restores the home
    `LiveOrderBanner` (it reads phone from that cache).
  - No additional prompt on the live order page — the number is captured at
    checkout.
- `/track/[phone]/page.tsx` — refactor to render `RecentOrdersList` (client
  fetch unchanged).
- `/track/page.tsx` — cases 1–3 above; empty state keeps existing card/copy
  plus the recovery form.

## Accepted residual risk (owner decision, documented here)

A person who knows another person's exact phone number can, after burning
rate limits, view that person's last 5 orders (friendly id, status, items,
totals) and open those orders' full `/track/order/{uuid}` pages (bearer-URL
PII risk already accepted in `security-attack-plan.md` 4.1). Mitigations:
per-IP 5/min + per-phone 3/min limits, strict validation, audit logging,
no response-shape oracle. Standard no-OTP tradeoff for MVP; WhatsApp/SMS OTP
is Phase 2 (provider-agnostic interface, reuse `pickupOtp.ts` patterns).

## Test contract changes

- `src/tests/unit/track/trackPageSession.test.tsx` — GAP-4 "zero phone
  inputs" contract REPLACED: input exists; no-session renders form; guest
  session with orderIds renders list; verified-phone still redirects.
- `src/tests/unit/actions/trackActions.test.ts` — add suites:
  `getRecentOrdersForSession` (no session → []; orderIds scoping; empty
  orderIds early-return) and `recoverOrdersByPhone` (invalid phone rejected
  without query; rate limit blocks; found → cookie re-mint asserted via
  cookies().set payload; unknown phone → data: []).
- `src/tests/unit/components/TrackRecoveryForm.test.tsx` (new) — prefills
  from `resto_customer_v1` when present; empty when cache absent; success →
  merges phone into cache without clobbering name/address; no auto-submit.
- `recent-orders-layout.test.tsx` must stay green (shared component keeps
  `customer-header-offset` main + heading).
- VC-2.5 / BUG-041 suites for `getOrdersByPhone` untouched (that action stays
  session-gated).

## Real-world behavior verification criteria (pass/fail)

Setup for every browser criterion: production build (`npm run build` +
`npm start`, real Supabase), Playwright or a physical phone. Test data: one
phone with an active order + one delivered order ("order phone"), one phone
with zero orders ("empty phone"). Admin panel open to cross-check status.
"Reopen" = close the tab/context and open the site again preserving storage
(simulates a normal phone browser; assumes the 7-day cookie or localStorage
survived — private/in-app browsers are covered by B3).

### A. Behavior (the actual user journey)

| ID | Real-life steps | Expected observable result | How verified |
|----|-----------------|---------------------------|--------------|
| B1 | Guest places order → closes browser → reopens site → taps Header "Track" | Recent Orders list renders the order (friendly ID, status, amount) with zero typing; status equals admin panel | Playwright: same storage state, close+reopen page, click Track; assert card |
| B2 | Same, but delete ONLY the `customer_session` cookie, then open `/track` | Empty-state card + phone input PREFILLED with saved number; tap "Find my orders" → list appears; reload → list persists (cookie re-minted) | Playwright: `context.clearCookies()` (localStorage kept) |
| B3 | Fresh incognito / new device (no cookie, no localStorage) → `/track` | Input empty; typing "order phone" → list appears; typing "empty phone" → "No orders found for this number." (no crash, same UI path) | Fresh Playwright context, two submissions |
| B4 | After B2 recovery, open home `/` | Home LiveOrderBanner shows the active order again (phone restored in `resto_customer_v1`, name/address untouched) | Playwright assert banner friendly ID; localStorage snapshot before/after |
| B5 | Fresh incognito → open a shared order link `/track/order/{uuid}` | Full tracking page renders; no login/recovery required (bearer capability unchanged) | Fresh context `goto`; assert order content |
| B6 | Recovery spam: 6 submissions within 1 minute (same client); 4 to the same phone | 6th IP-bucket / 4th phone-bucket attempt returns "Too many attempts. Try again in a minute."; no order data returned | Unit test on both buckets (per-instance limiter; documented BUG-003 limitation) |
| B7 | Recover "empty phone" vs "order phone" | Both respond `{ success: true, data: [...] }` / `data: []` — no status/timing oracle; list objects contain NO name/address/phone/rider PII | Unit test asserts response shape + key allowlist |
| B8 | After B2/B3 recovery, inspect the signed `customer_session` | `phone === ''`, `phoneVerified === false`, `orderIds` = exactly the recovered order IDs (≤5) | Unit test decodes token / asserts `signCustomerSession('', ids, false)` + cookie options |
| B9 | Recovered order during cancel window → open order page | Tracking + cancel preview load normally (recovered orderIds are in the session capability) | Playwright on a COD test order |
| B10 | Order → `/track` in the SAME session (no cookie loss) | List renders immediately, no phone form shown (case 2) | Playwright same-context flow |
| B11 | Open invalid/deleted order UUID | "Order Not Found" — unchanged | Existing unit/E2E |

### B. Timing (measured, not claimed)

One Supabase round trip from this machine is ~600–800ms (measured in the
2026-10-28 performance batch); the recovery path adds one JWT sign (~10ms).

| Path | Target |
|------|--------|
| `/track` list, desktop, cold cache | ≤ 2.0s to order cards |
| `/track` list, mobile Slow-4G (150ms/1.6Mbps/4× CPU) | ≤ 4.0s to order cards |
| Recovery submit → list rendered (desktop) | ≤ 2.0s |
| Existing pages | No regression vs 2026-10-28 baselines (`/checkout` 460ms, `/track` 144ms, `/admin/login` 198ms ±100ms) |

### C. Gates

| Gate | Command | Pass condition |
|------|---------|----------------|
| G1 | `npm run lint` | clean |
| G2 | `npx vitest run` on touched files (trackPageSession, trackActions, TrackRecoveryForm, RecentOrdersList, recent-orders-layout, bug-051-061-062, live-order-banner, vc-2.5) | green |
| G3 | `npm run test` (full, ~2,650) | green |
| G4 | `npm run build` | passes |
| G5 | `npm run verify:static` | passes (no hardcoded phone/brand values in new code) |
| G6 | Route audit `/track` | HTTP 200, sane headings (existing e2e) |

Evidence = command output + timings + Playwright results for B1–B5, B9, B10.
No "works" claims without those artifacts.
