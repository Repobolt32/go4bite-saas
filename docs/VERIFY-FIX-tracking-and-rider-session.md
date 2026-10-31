# Verification Criteria — Tracking Auth Fix + Rider Session Fix

Written 2026-10-12. This is the pass/fail checklist for the Goa fix session.
The `/goal` is already set in this repo — run `goal_status` to see it.

---

## A. Ideal / Correct Behavior (the spec)

### A1. Customer tracking (order page)
- `/track/order/{orderId}` where `{orderId}` is a valid, existing order:
  - **Always renders**, regardless of cookie state (fresh browser, incognito,
    WhatsApp/in-app preview, cleared cookies, second order placed on another
    device).
  - The unguessable UUID orderId **is** the access credential
    (bearer-capability URL). `customer_session` cookie is an optional
    enhancement, never a requirement.
- Invalid UUID or nonexistent orderId → "Order Not Found". Nothing else.
- `/track` and `/track/{phone}` keep their current session-based behavior —
  the capability applies ONLY to the per-order URL.
- Failures are surfaced: `getOrderById` returns an explicit outcome, not a
  silent `null` that indistinguishably means "bad auth", "no order", or "DB error".

### A2. Live rider location on the order page
- When `order_status === 'out_for_delivery'` and the order is NOT Rapido:
  - Rider coordinates from `riders.current_location` (written correctly by
    the rider app every ~6–11s — verified in DB) render on the map within
    ~10s of page load.
  - The 30s "Rider location unavailable" timeout banner **clears** as soon as
    a location arrives; it only shows if genuinely nothing arrived in 30s.
  - Polling continues so the map keeps updating while the rider moves.
- Rapido-booked orders: never poll, never show the in-app rider banner
  (unchanged current behavior — keep it).
- Delivered/cancelled orders: no polling lifecycle weirdness.

### A3. Rider session
- The 7-day `rider_session` httpOnly cookie is a **sliding window**: every
  server action that re-signs the token writes the new JWT back into the
  cookie (fresh 7-day expiry). A rider who uses the app at least once a week
  is never logged out.
- Token refresh runs on dashboard mount **and** periodically (24h) — not
  "once ever per page load".
- The dashboard does **NOT** log out on a single failed poll or network hiccup:
  - A network/timeout error is distinguished from a definitive auth expiry
    (epoch bump, deactivation, malformed token).
  - Only 3 consecutive definitive auth-expiry results trigger
    `handleAuthExpired` (≈30s of consistent failure).
- Real expiry (password reset / device logout / deactivation) still logs out
  promptly — revocation must stay intact.

---

## B. Verification Criteria (pass/fail)

Run order: Tier 1 → Tier 2 → Tier 3 → manual VC checks → Tier 4 before deploy.

### VC1 — Fresh-browser tracking (manual + E2E)
**Setup:** delete `customer_session` cookie (or fresh incognito window).
1. Open `/track/order/{real UUID of an existing order}`.
2. Expected: full order page renders (status, items, totals). NOT "Order Not Found".
**PASS:** page renders with correct order data; no blank state; no redirect.

### VC2 — Rider location end-to-end (needs live order)
**Setup:** rider app online, order accepted → picked → `out_for_delivery`,
rider sending GPS (check `riders.current_location` is non-null and
`rider_locations` has recent rows).
1. Open `/track/order/{orderId}` in the rider's/incognito browser (VC1 setup).
2. Within ~10s: map shows rider coordinates ≈ rider's GPS fix.
3. Move rider (or wait for fixes); map updates on the next poll without reload.
**PASS:** coordinates fetch and render; timeout banner absent or self-clearing.

### VC3 — Rapido exclusion (regression)
Rapido-booked order in `out_for_delivery`:
**PASS:** no location polling, no rider banner, no network calls to
`getRiderLocationForOrder`. (Check OrderTracker tests + manual.)

### VC4 — No security regression
1. Invalid UUID `/track/order/00000000-0000-0000-0000-000000000000` → "Order Not Found".
2. Non-UUID junk in the path → "Order Not Found" (no 500, no stack trace).
3. `/track` with no session → still shows the "No orders to track yet" page.
4. `/track/{phone}` without a session → still gated (no order enumeration via phone).
5. No response shape that lets an attacker distinguish "wrong auth" vs "order doesn't exist" faster than trying UUIDs (UUIDs are unguessable; this is accepted).
**PASS:** all 5 hold.

### VC5 — Rider sliding session
1. Sign in on rider dashboard; note `rider_session` cookie expiry (T+7d).
2. Trigger `refreshRiderSessionToken` (visit dashboard / simulated refreshed token).
3. **PASS:** cookie value changed AND expiry is re-set to now+7d (read cookie in devtools; `httpOnly`, `secure` in prod, `sameSite=lax`, `path=/` preserved).
4. Simulated aged session (forge/sign a token ~6 days old in a test) → dashboard visit → NOT redirected to login; new cookie minted.
5. Unit test asserts: cookie has been `set` with the new token after refresh.

### VC6 — Transient-failure tolerance
1. Unit test: `getRiderActiveOrders` returns `authExpired` once → dashboard stays mounted, no redirect.
2. Unit test: 3 consecutive `authExpired` → `handleAuthExpired` fires (banner + redirect to `/rider/login`).
3. Unit test: a thrown network error (fetch rejects) in refreshData → no redirect, data retried on next 10s poll.
4. Unit test: an explicit invalid-token error (epoch mismatch / deactivated) on first occurrence → counts toward the 3-strike counter (still no instant logout) but is classified as definitive, not "network".
**PASS:** all 4 behaviors observable in unit tests.

### VC7 — Refresh cadence
Unit test: with fake timers advancing 24h (and a second call at 48h), `refreshRiderSessionToken` is called again after each interval; in-memory token is replaced by the returned token for subsequent calls (getRiderStats/getRiderActiveOrders receive the new token).
**PASS:** refresh called on mount + after each 24h tick; polls after refresh use the new token.

### VC8 — Automated gates
| Tier | Command | Required |
|------|---------|----------|
| 1 | `npm run lint` | clean |
| 1 | `npx vitest run` on every touched test file | green |
| 2 | `npm run build` | passes |
| 3 | `npm run test` (full) | green before commit |
| 4 (pre-deploy) | `npm run test:e2e:smoke` then `npx playwright test` | green |

TEMPLATE-DRIFT gate tests must stay green (no hardcoded restaurant values).

### VC9 — Old-contract tests migrated, not silently deleted
These suites assert the OLD strict gate / old refresh behavior and MUST be
updated to the new contract, then pass:
- `src/tests/unit/actions/trackActions.test.ts` (session-required cases → capability cases)
- `src/tests/unit/actions/bug-038-045-regression.test.ts`, `bug-034-037-regression.test.ts`
- `src/tests/unit/actions/orderActions.test.ts` (cookie-set on order creation — keep)
- `src/tests/unit/track/trackPageSession.test.tsx`
- `src/tests/unit/actions/failure-path-sweep.test.ts`
- `src/app/rider/dashboard/page.test.tsx` (refresh/auth-expired mocks)
- `realtimeGates.test.ts` (polling-structure assertions intact)

**PASS:** every listed suite green; `git grep` shows no test asserting
"missing cookie ⇒ null order" for a valid UUID.

### VC10 — E2E smoke
`npm run test:e2e:smoke` — 6 specs / 15 tests green (cart, COD happy+cancel,
blocked-order, owner-rider, razorpay CSP).
Note: E2E specs that deep-link to `/track/order/{id}` (cod-happy-path,
cod-cancel-window, failure-path-sweep, w2-w5) must pass WITHOUT relying on the
old cookie gate — if they were setting `customer_session` cookies as a
workaround, that setup may be removed; the capability URL is what's being tested.

---

## C. Quick manual smoke script (10 min, after deploy)

1. Incognito → open a live delivered-recently order tracking URL → page renders. ✅ VC1
2. Rider app: accept an order, pick up, start delivery → open tracking URL → map shows rider within 10s. ✅ VC2
3. Kill rider GPS / log rider out → banner appears after 30s, page itself stays alive. ✅ A2 edge
4. Rider dashboard: stay open 25 min with flaky network (throttle to Slow 3G) → no forced logout. ✅ VC6
5. Rider: `data:`/devtools — cookie expiry slides after refresh. ✅ VC5
6. Password reset via owner dashboard → rider's next poll logs out (revocation intact). ✅ A3

---

## D. Root-cause map (for the fixer)

| Symptom | Root cause file:line | Fix touches |
|---|---|---|
| Customer blank page in fresh browser | `src/app/actions/trackActions.ts:72` (getOrderById gate), `:97` (getRiderLocationForOrder gate) | both + `src/lib/auth.ts` (optional session helper) + order page error surfacing |
| Silent null hides failure | same lines | return shape: `{ data?, error? }` from actions; page renders message |
| Rider logged out quickly | `src/app/actions/riderActions.server.ts:188-192` (no cookie write) | write cookie via `(await cookies()).set('rider_session', newToken, ...)` |
| Logout on first poll failure | `src/app/rider/dashboard/page.tsx:157-164,180-183` (instant redirect on authExpired), 10s poller | 3-strike counter, error classification, only definitive expiry counts |
| Refresh once-ever | `src/app/rider/dashboard/page.tsx:206-212` | mount + 24h interval |
| No middleware renewal | no `middleware.ts` matcher for `/rider/*` (optional) | optional: proxy-side sliding refresh if desired — NOT required for VC pass |

---

## E. Handoff block for a fresh session (paste into /goal)

```
OBJECTIVE:
Fix two broken flows.
(A) Customer tracking blank in fresh browsers: getOrderById / getRiderLocationForOrder
    (src/app/actions/trackActions.ts:72,97) gate on cookie + phone + orderIds snapshot →
    silent null. Switch to bearer-capability auth: valid UUID orderId = access, session is
    an optional enhancement; surface failures instead of silent null.
(B) Rider app logs out spuriously: refreshRiderSessionToken (src/app/actions/riderActions.server.ts:188)
    re-signs the JWT but never writes it back into the httpOnly rider_session cookie;
    dashboard guard redirects on the first poll failure. Fix: write refreshed cookie
    (sliding 7-day window), tolerate transient failures (3-strike), refresh periodically.

SUCCESS CRITERIA (full pass/fail details in this file, sections A/B):
VC1 fresh-browser /track/order/{valid UUID} renders full page + map polling
VC2 rider coords visible ~10s after load; timeout banner self-clears
VC3 Rapido exclusion preserved
VC4 no phone-URL leak; invalid UUID → "Order Not Found"
VC5 refreshed JWT persisted to rider_session httpOnly cookie (secure/lax/path=/)
VC6 single failure ≠ logout; 3 consecutive definitive expiries do
VC7 refresh on mount + 24h interval; later calls use new token
VC8 tiered gates: lint + touched vitest (T1), build (T2), full test (T3), e2e smoke
VC9 listed old-contract test suites updated and green
VC10 npm run test:e2e:smoke passes

CONSTRAINTS:
- Restaurant-neutral; env-driven values only (TEMPLATE-DRIFT is a gate)
- No migration needed; razorpay.ts + admin auth off-limits
- Server Actions keep { success, data?, error? }; strict TS, no any
- Phone alone is NOT a credential; bearer-capability applies only to order UUIDs
- Cookie writes only inside server actions
- Verification tiered per AGENTS.md; no "done" claim without tier evidence

WORKFLOW (ordered):
1. Read docs/VERIFY-FIX-tracking-and-rider-session.md fully (root-cause map in D)
2. Fix A: trackActions auth relaxation + error surfacing (VC1–VC4)
3. Fix B: cookie write in refreshRiderSessionToken + dashboard 3-strike guard (VC5–VC7)
4. Update old-contract tests (VC9), run Tier 1 + Tier 2 gates (VC8)
5. Full test + e2e smoke (VC8, VC10); manual smoke script in section C
```
