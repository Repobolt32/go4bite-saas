# Path Test Plan — Resto Template (Bug-Hunting)

Two lenses, one goal: find hidden bugs by *walking paths*, not reading code.

- **Part A — Scenario walks** (manual / real-world): break one thing, walk the whole flow.
- **Part B — Systematic matrix** (agent-runnable): every surface × happy / fail / edge.

**Passing rule:** a path passes only when order state, money state, and what every role sees
all end up correct — never just because the screen looks fine.

Companion: `KNOWN-BUGS.md` (findings registry, T-xxx entries). Part A adapted from the
desktop failure-path plan; Part B from the clone-verification session.

---

## How to run (agent instructions)

Repo: `E:\desktop\landing-page-restoloop\go4bite-new` · Test project ref: `klvrllsgmcgzohogcwxq`
(creds in `.env.e2e`, git-ignored).

- Env vars do NOT persist between shell calls — re-hydrate in the SAME invocation:
  `Get-Content .env.e2e | ForEach-Object { if ($_ -match '^([^#][^=]+)=(.+)$') { Set-Item -Path "env:$($matches[1])" -Value $matches[2] } }`
- Free ports 3000 AND 3001 before Playwright (config has two webServer entries; :3001 is keyless).
- NEVER pipe Playwright output through Select-String/Out-String (buffering hangs). `Tee-Object` only.
- Full suite ≈ 8 min / 49 tests. Known noise to ignore: GoTrueClient multiple instances, Maps
  Marker deprecation, next/image warning, ECONNRESET in webServer log.
- Offline/delivery global-toggle specs can interfere with parallel checkout tests — isolate
  those (single spec or `--workers=1`) before filing a failure.
- Use subagents for independent surfaces; keep state-mutating runs (global toggles, DB seed) serial.
- Safety: never touch `.env`; never commit; never delete/move files without explicit ask;
  `.planning/` read-only; no destructive migration edits; Razorpay/auth code needs approval.

Baselines before hunting: `npm run test` (unit) → integration suite → full `npx playwright test`.
Record counts. Do not hunt until the baseline is understood.

---

## Part A — Scenario walks

Test by situation, not by feature. **Break** = the one thing you wrong. **Should be** = correct
outcome (money + order state are truth). **Watch for** = typical wrong outcomes to catch.

### 1. Customer — Location & Serviceability

**1.1 Location permission denied** — Deny permission → checkout → Detect Location.
Should be: clear message + map fallback, drag-pin continues, submit blocked until real pin;
restaurant coordinates never silently used. Watch: dead end; restaurant pin as delivery pin; ₹0 fee.
**1.2 Geolocation unsupported (old browser/webview)** — No geolocation support at all.
Should be: same soft fallback; ordering never dead-ends. Watch: error only, no way to order.
**1.3 Address outside delivery radius** — Pin beyond max radius → submit.
Should be: error with distance, coordinates cleared, both pay buttons blocked, fee reset.
Watch: old coordinates still submit; stale fee; out-of-range accepted.
**1.4 Distance service unavailable** — Route calc fails (no key / network blocked).
Should be: server rejects submission — never accepted with zero fee. Watch: free-delivery exploit.
**1.5 Restaurant closed mid-checkout** — Owner goes offline with customer cart full.
Should be: rejected "restaurant unavailable", cart preserved. Watch: accepted while closed; cart wiped.
**1.6 Delivery disabled globally** — Owner disables delivery mid-checkout.
Should be: rejection + location detection also refuses. Watch: order slipping through before next load.

### 2. Customer — Ordering & Cart

**2.1 Item becomes unavailable in cart** — Owner disables item customer already has.
Should be: server rejects naming the item; cart shows what to remove. Watch: phantom item accepted.
**2.2 Price changed in cart** — Owner changes price after add.
Should be: server recalculates from real price; client never trusted. Watch: client total charged.
**2.3 Two customers, same item** — Submit simultaneously.
Should be: atomic; no partial order, no duplicate charge. Watch: order row without items; double insert.
**2.4 Cart tampering** — Edit storage: price 200→1, qty→9999.
Should be: server ignores client prices entirely; absurd qty rejected. Watch: client totals accepted.
**2.5 Refresh/back/double-click during checkout** — At each step.
Should be: no duplicate order; submit disabled while loading. Watch: two orders from one click.
**2.6 Session expiry / old tracking link** — Open stale link (other browser / past week).
Should be: polite denial; no order data leaked. Watch: details visible without authorization.

### 3. Payment

**3.1 Internet dies during payment** — Cut network right after payment window opens.
Should be: order stays pending; late confirmation recovered via webhook; never silently charged
with a dead order. Watch: money taken, order stuck forever; retry double-pays.
**3.2 Payment succeeds, confirmation lost** — Block the verify request.
Should be: webhook marks paid exactly once — idempotent. Watch: double confirm; stuck pending.
**3.3 Payment cancelled by customer** — Dismiss payment window, retry.
Should be: pending; retry reuses the same payment order; loading resets. Watch: stuck spinner; new charge.
**3.4 Payment failed (bank decline)** — Failure instrument.
Should be: clear failure; not marked paid; retry or switch COD. Watch: marked paid on failure.
**3.5 Refund on cancelled-but-paid** — Auto-cancel fires mid-payment, money still lands.
Should be: revived if allowed, else flagged for refund — money never lost silently. Watch: paid+cancelled forever.
**3.6 COD cancellation window** — Cancel right after placing (works) vs after prep (refused).
Should be: allowed only in window, reason recorded. Watch: cancelled order still shown to rider.

### 4. Owner

**4.1 Order appears while dashboard closed** — Place order, then open dashboard.
Should be: visible immediately, correct items/total/address/pin. Watch: missing until manual refresh.
**4.2 Owner cancels paid order** — With reason.
Should be: cancelled + who/why recorded; refund triggered/flagged; customer tracking reflects it.
**4.3 Status changes while customer watches** — Advance each status.
Should be: tracking updates in order, never backwards. Watch: stale "confirmed" while out for delivery.
**4.4 Menu edit during active orders** — Change price/name of item in a placed order.
Should be: placed order keeps order-time price; new orders use new price. Watch: old totals mutating.
**4.5 Actions on already-cancelled order** — Advance/cancel/modify again.
Should be: rejected cleanly. Watch: original cancel reason overwritten; status un-cancelled.

### 5. Automation & Timers

**5.1 Auto-cancel vs slow customer** — Unpaid order sits past window.
Should be: auto-cancelled with marker; late payment → revive-or-refund. Watch: timer cancelling paid orders.
**5.2 Auto-cancel vs payment race** — Pay at the last seconds.
Should be: exactly one outcome — paid+confirmed XOR cancelled+refunded. Watch: both/neither written.
**5.3 Offers expiring mid-checkout** — Offer expires between apply and submit.
Should be: server recomputes with valid offers only. Watch: expired discount applied server-side.
**5.4 Cron running twice** — Invoke twice back to back.
Should be: idempotent. Watch: double refunds, duplicate notifications.

### 6. Rider

**6.1 Rider goes offline after accepting** — Airplane mode mid-shift.
Should be: owner can see stalled delivery and reassign; updates fail visibly. Watch: stuck OFD, silent failure.
**6.2 Two riders accept same order** — Race.
Should be: one winner, other gets "already taken". Watch: both feel ownership; double earnings.
**6.3 Premature "delivered"** — Mark delivered before pickup/customer.
Should be: blocked until required confirmation. Watch: skipped statuses accepted.
**6.4 Rider session expiry mid-shift** — Token expires, then act.
Should be: forced re-login, order state untouched. Watch: action applied unauthenticated; crash loop.
**6.5 Earnings on cancelled/revived orders** — Inspect payout view.
Should be: nothing for cancelled; exactly one payout for revived delivered. Watch: paid for cancelled.

### 7. Environment & Connectivity

**7.1 Slow network (3G)** — Walk full flow throttled.
Should be: loaders everywhere; no double submits; clear timeouts. Watch: invisible waits, half-rendered checkout.
**7.2 Full offline** — Offline on each page, then reconnect.
Should be: clear handling; no corrupted state; clean recovery. Watch: cart wiped; ghost "order placed".
**7.3 App backgrounded mid-flow** — During payment/location; return later.
Should be: state survives or resets cleanly; payment reconciled. Watch: lost callback; stuck spinner.
**7.4 Old cached version** — Old tab after new deploy → submit.
Should be: works against old contract or fails with "refresh please" — never corrupts. Watch: silent misbehavior.

---

## Part B — Systematic matrix (agent PASS/FAIL hunt)

For each row: execute → record PASS / FAIL / BLOCKED + exact evidence (command + observed).
Add rows whenever a new transition is discovered. Every FAIL → T-xxx entry in `KNOWN-BUGS.md`.

### B1 · Customer surface

- Menu loads: with images; with NULL `image_url` + NULL `category_id` (clone condition) → PASS
  requires non-empty menu; zero items; unavailable items hidden; 100+ items volume sanity.
- Cart: add/remove/qty bounds; reload persistence; corrupt storage auto-repair; legacy key
  migration; multi-tab conflicts; tamper (price→1, qty→9999, negative qty, unknown item id).
- Cart vs menu drift: price change → server recompute; item removed → named rejection.
- Checkout validation: blank/whitespace address; phone formats; missing geo; radius in/out
  boundary; route service down (server gate, never ₹0 fee); below min order; closed mid-flow;
  delivery off mid-flow; stale preview fee.
- Offers: percent/flat happy; expired mid-checkout; max_amount cap; tampered config
  (negative/NaN/huge); duplicate active types; stacking rules.
- Payment: Razorpay success/failure/cancel-retry; signature tamper; forged webhook signature
  rejected; webhook replay idempotent; lost confirmation recovered; internet cut mid-payment.
- Tracking: status order; refresh mid-flow; never backwards; stale/expired session denied;
  COD cancel window; paid cancel → refund path.
- License: valid / expired / unset → correct lock-screen state; license service unreachable.

### B2 · Admin surface

- Login: happy; wrong password; brute-force rate limit; session expiry; **rider token must NOT
  reach admin** (role-claim middleware).
- Orders: accept/prep/ready/dispatch manual; batch combine (detour ≤1.4×, savings >0; chips
  suppressed otherwise); OFD cancel blocked; actions on cancelled rejected; dashboard closed →
  order visible on open with correct totals.
- Menu edit during active orders → placed order keeps order-time price.
- Refunds: `requires_refund` sweep; `refund_processing` recovery; owner cancel paid → flag +
  customer notice.
- Offers CRUD: invalid config rejected; duplicate active type rejected by DB constraint.
- Settings: delivery on/off; closing time; `app_settings` save (TEXT `id` — watch cast errors);
  coordinate change reflected in batch SQL.
- Reports: soft-deleted excluded; date boundaries; rider payouts correct.
- Rider management: create/deactivate → token revoked immediately; settlement increments once.
- Cron: auto-cancel expired (auto marker); double-run idempotent; late payment after cancel →
  revive-or-refund.

### B3 · Rider surface

- Login/logout; revocation on deactivate/password change; session expiry mid-shift.
- Broadcast → accept (null `distance_km` repaired via route lookup); start; deliver; settlement.
- Two riders race one order → one winner, no double earnings.
- 2-active-order cap under concurrent accepts (DB trigger, not just JS check).
- Location updates: invalid coords rejected; retention purge job exists.
- Offline → reconnect; stale broadcasts ignored; failed updates visible, never silent success.
- Earnings: cancelled → none; revived + delivered → exactly one payout.

### B4 · Platform & data

- **Clone drill:** brand-new blank Supabase project; apply `supabase/migrations/` + run
  `docs/clone-config.sql` ONLY; no manual DB edits → app boots, menu loads, order places.
- Branding per clone: restaurant name/logo/coordinates render from `NEXT_PUBLIC_RESTO_*` +
  `docs/clone-config.sql` values only — no hardcoded brand string anywhere (TEMPLATE-DRIFT
  tests must stay green).
- DB on fresh clone: FKs/constraints active (`orders_batch_id_fkey`, rider cap trigger, customer
  upsert trigger, money/CHECK constraints); `search_path` pins present; no `text = integer` casts.
- RLS: anon reads menu; direct anon writes blocked; service-role flows work.
- Security: CSP prod vs dev; rider API CORS pinned; `E2E_MODE` cannot bypass in production
  builds; no secrets in client bundle; role claims verified.
- Webhook: 5xx on DB failure (triggers retries); 200 only for idempotent replay; forged → 4xx.
- License: valid/expired/unset; central service down → defined behavior.
- Input bounds: phone, address, qty, coordinates, offer config — all validated server-side.

### B5 · Cross-cutting

- Concurrency: double accept, double combine, double pay, double cancel.
- Time: midnight boundaries, closing time, offer expiry exact tick, auto-cancel boundary.
- Network: slow/lossy, retries, backgrounded, cached old deploy.
- Volume: 100+ menu items; 50+ orders in admin.
- **Regression rule:** every T-xxx bug gets one regression check so it can never come back.

---

## Part C — Bug handling & deliverable

For each FAIL, append to `KNOWN-BUGS.md`:

```
## T-0xx — <one-line title>
- Symptom: what a user/role sees
- Repro: exact steps/command
- Root cause: the mechanism (with file/migration)
- Fix: what changed (if authorized; otherwise proposed)
- Proof: command + result that proves it
```

Deliverable per session:
1. PASS/FAIL matrix (one row per path above, evidence column).
2. New T-xxx entries filed.
3. BLOCKED list with reasons (e.g., live Razorpay money cycle, Android device tests).
4. Final verification: `npm run build` && `npm run test` && `npm run lint` (all must pass).
