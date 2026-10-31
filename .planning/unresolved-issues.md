# Go4bite — Unresolved Issues Registry

This file contains all remaining, unresolved bugs, security gaps, and architectural concerns in the project. All previously solved issues have been filtered out.

---

## 🔴 CRITICAL & HIGH (4)

### 1. Realtime Tracking Layer Blocked by RLS Policies (BUG-12)
*   **File:** Database Schema (`orders` table policies) & [src/lib/supabase.ts](file:///E:/desktop/go4bite/go4bite-code/src/lib/supabase.ts)
*   **Issue:** The client-side realtime subscription uses the **anon** client key. However, the RLS policy on the `orders` table restricts access using `customer_phone = auth.jwt() ->> 'phone'`. Because customer/rider sessions are custom JWTs stored in cookies or localStorage (not Supabase Auth JWTs), `auth.jwt()` is `null` for the anon role, blocking clients from receiving live updates in production.
*   **Fix:** Refactor client-side order tracking queries to fetch securely through a verified Server Action or transition to an authenticated realtime channel.

### 2. Google Maps API Failure Silently Waives Delivery Radius/Fees (BUG-10)
*   **File:** [src/app/actions/orderActions.ts](file:///E:/desktop/go4bite/go4bite-code/src/app/actions/orderActions.ts)
*   **Issue:** `getGoogleMapsRouteData` returns `null` on failure (network error, rate-limit, missing key). When this happens, `createOrder` sets `distanceKm = 0` and `deliveryFee = 0`, bypassing the max delivery radius check and charging the customer a ₹0 delivery fee.
*   **Fix:** Throw an error or reject order placement if route calculations fail and coordinates are out-of-bounds, rather than defaulting to ₹0.

### 3. Rider Batching UI Unreachable (BUG-02) — RESOLVED
*   **File:** [src/components/rider/OrderBroadcast.tsx](file:///E:/desktop/go4bite/go4bite-code/src/components/rider/OrderBroadcast.tsx) & [src/components/rider/TerminalView.tsx](file:///E:/desktop/go4bite/go4bite-code/src/components/rider/TerminalView.tsx)
*   **Resolution:** `TerminalView.tsx:69-73,306` now resolves multiple active orders and renders the grouped batch-trip card; batching is owner-decided (combineAndDispatch / combineHeldPair), rider accept stays solo-only FCFS.
*   ~~**Issue:** Although the backend supports batching (up to 2 active orders), the frontend rider app only renders a single `activeOrder` and `OrderBroadcast` halts if `hasActiveOrder` is true. A rider can never actually receive or accept a second order from the UI.~~
*   ~~**Fix:** Update `OrderBroadcast` to remain active when `activeOrdersCount < 2` and modify `TerminalView` to support toggling/rendering multiple active orders.~~

### 4. Playwright E2E Tests Missing Browser Binaries (TEST-04)
*   **File:** Playwright test environment
*   **Issue:** The Playwright E2E tests fail to run on this host because the required browser binaries (chromium/headless shell) are missing.
*   **Fix:** Run `npx playwright install` to install required test browser executables.

---

## 🟡 MEDIUM (5)

### 5. No Rate Limiting on Rider Login (BUG-05)
*   **File:** [src/app/actions/riderActions.ts](file:///E:/desktop/go4bite/go4bite-code/src/app/actions/riderActions.ts)
*   **Issue:** `loginRider` performs unbounded `bcrypt.compare` operations per request without rate limiting, leaving the endpoint open to brute-force credential stuffing and CPU exhaustion.
*   **Fix:** Implement local or Redis-based rate limiting on the login server action.

### 6. Excessive PII in Production Logs (QOL-12)
*   **File:** All Server Actions ([src/app/actions/](file:///E:/desktop/go4bite/go4bite-code/src/app/actions/))
*   **Issue:** Console log statements (`console.log` / `console.error`) dump full customer and order objects containing phone numbers and delivery addresses.
*   **Fix:** Implement log sanitization or configure a production logger that only prints IDs.

### 7. Grace Period Timer Drift & Client Clock Skew (RUN-02)
*   **File:** [src/components/OrderTracker.tsx](file:///E:/desktop/go4bite/go4bite-code/src/components/OrderTracker.tsx) & [src/app/track/order/[id]/page.tsx](file:///E:/desktop/go4bite/go4bite-code/src/app/track/order/%5Bid%5D/page.tsx)
*   **Issue:** Order cancellation eligibility and countdowns rely on `Date.now()` (the client's clock). If the client clock is skewed, the cancellation button may disappear instantly or remain active too long.
*   **Fix:** Calculate a server-client clock delta during initial load and use server timestamp as the absolute ground truth.

### 8. Owner Grace Period Delay Queue Sync Collisions (RUN-03)
*   **File:** [src/components/owner/OwnerDashboardClient.tsx](file:///E:/desktop/go4bite/go4bite-code/src/components/owner/OwnerDashboardClient.tsx)
*   **Issue:** `setTimeout` appends an order to the dashboard queue after 30 seconds, even if the customer cancelled the order at 15 seconds.
*   **Fix:** Maintain pending orders in a ref queue, and remove them dynamically upon receiving realtime UPDATE/DELETE events.

### 9. Dev Dependency Vulnerabilities (SEC-01)
*   **File:** `package.json` / dependency tree
*   **Issue:** Vulnerabilities exist in dev dependencies (`axios` via capacitor/localtunnel, `postcss` via next, and `tar`).
*   **Fix:** Run `npm audit fix` for safe updates; review capacitor package upgrades if needed.

---

## 🟢 LOW (4)

### 10. Web Geolocation Rate Overwhelms Server Rate Limiter (BUG-15)
*   **File:** [src/hooks/useBackgroundLocation.ts](file:///E:/desktop/go4bite/go4bite-code/src/hooks/useBackgroundLocation.ts)
*   **Issue:** Geolocation `watchPosition` on browsers can fire once per second, sending location writes to `updateLocation` that trigger the server-side rate limit of 12 requests/minute.
*   **Fix:** Throttle client geolocation updates in browser/web environments (e.g. max once per 10-15 seconds).

### 11. OrderTracker Realtime Throttle Drops Updates (BUG-16)
*   **File:** [src/components/OrderTracker.tsx](file:///E:/desktop/go4bite/go4bite-code/src/components/OrderTracker.tsx)
*   **Issue:** `throttledUpdate` is a leading-edge-only 500ms throttle with no trailing call. Rapid consecutive updates can discard the final status update (e.g. status moving to `delivered`), leaving the customer tracker stuck in the previous step.
*   **Fix:** Implement a proper debounce/throttle that guarantees the trailing edge call executes.

### 12. CheckoutSummary.tsx Missing image sizes Prop (LOW-06)
*   **File:** [src/components/CheckoutSummary.tsx](file:///E:/desktop/go4bite/go4bite-code/src/components/CheckoutSummary.tsx)
*   **Issue:** The Next.js `Image` component lacks a `sizes` attribute, resulting in unoptimized layouts and console warnings.
*   **Fix:** Add appropriate responsive `sizes` prop.

### 13. Test Files Use Inconsistent Mock Patterns (LOW-14)
*   **File:** Unit and integration test files ([src/tests/](file:///E:/desktop/go4bite/go4bite-code/src/tests/))
*   **Issue:** Tests mix manual mocks with standard `vi.fn()` + `mockResolvedValue` patterns.
*   **Fix:** Refactor test mocks to standard Vitest conventions.
