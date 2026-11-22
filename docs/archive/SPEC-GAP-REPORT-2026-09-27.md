# Spec-vs-Code Gap Report — 2026-09-27 — HISTORICAL

> **Pre-SaaS snapshot.** Findings below refer to the clone-per-restaurant
> codebase. The repo now targets multi-tenant SaaS (one shared DB, path slugs);
> see `AGENTS.md` and `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md`.

Branch: `fix/known-bugs-round-2` @ `08566eb`
Method: parallel spec-vs-code audits (read-only) against `todo.md`, `credit-system.md`, `delivery-todp.md`, `README.md`, `docs/DEPLOY-CHECKLIST.md`, `docs/clone-config.sql`.

**Headline:** Three specs in flight. Two are essentially untouched in code (settlement handshake, quota/credit system); the template/debranding checklist is ~80% done with no hard blockers left.

---

## 1. 2-Way Settlement Handshake (spec: `todo.md:1-68`)

**Verdict: NOT IMPLEMENTED.** Code still has the original single-step `settleWeeklyPayout` immediate-settlement flow.

| Status | Count |
|---|---|
| DONE | 5 |
| PARTIAL | 7 |
| NOT DONE | 22 |

What exists (the pre-existing base, not the feature):
- `supabase/migrations/20260616000000_create_rider_settlements.sql:16-17` — unique `(rider_id, week_start)` index; `:24-33` RLS service-role only
- `src/app/actions/settlementActions.ts:68-77` — blocks settle with in-flight orders
- `src/components/owner/RiderPayoutsPanel.tsx:157-163` — note input passes through
- `src/components/rider/EarningsView.tsx:58-68` — fetches settlement status on mount

What's missing (all of it):
- **DB:** no `status` / `initiated_at` / `acknowledged_at` columns on `rider_settlements` (see `src/types/database.types.ts:817-857`), no backfill migration
- **Actions:** no `initiateSettlement`, no `acknowledgeSettlement`, no `cancelPendingSettlement` (grep = 0 hits in `src/`); `settlementActions.ts:144-168` still runs `increment_rider_settlement` RPC immediately on settle instead of on rider ack; no frozen `initiated_amount` (`:122-138` overwrites totals each call)
- **Owner UI:** `RiderPayoutsPanel.tsx:174` still says "Settle"; no yellow "Waiting for rider" state (`:151-154` only Settled/Settle branches); no polling/realtime (`:38-47` single fetch); no cancel link
- **Rider UI:** `EarningsView.tsx` has no pending banner, no "Confirm Receipt" button, no double-tap disable; badges (`:167-206`) driven off amounts, not `status`
- **Edge cases:** amount freeze, week rollover semantics, double-ack idempotency — all absent
- **Tests:** `settlementActions.test.ts:25-190` only covers old `settleWeeklyPayout`; `e2e/settlement-flow.spec.ts:84-149` only asserts panels render

Rough effort: **2–3 days** (migration + 3 actions + 2 UI surfaces + realtime + tests).

---

## 2. Order Quota / Plans / Credit System (specs: `todo.md:71-137`, `credit-system.md`)

**Verdict: 0% built** — pricing is finalized on paper only. Correctly-honored "do not build yet" items excluded from the gap.

| Status | Count |
|---|---|
| DONE (invariants that hold) | 4 |
| PARTIAL | 1 |
| NOT DONE | 14 |
| SPEC-SAYS-DON'T-BUILD (correctly absent) | 7 |

Invariants that hold (mostly vacuously — no quota code exists to violate them):
- `createOrder` never blocks at quota — `src/app/actions/orderActions.ts:121-137` gates only `licenseState==='locked'`
- Manual UPI only, no Razorpay SaaS subscription code
- `LicenseLock.tsx` / `license.ts` untouched, no regression
- Expiry remains the single block condition; `grace` does not block

Missing (every buildable item):
- **Metering:** no `getMonthlyUsage()` anywhere (grep 0 hits); no IST billing-month count
- **Plan fields:** `src/lib/license.ts:23,41` payload is `{plan_expiry, active}` only — no `plan_id/included_orders/overage_rate/price_locked`; no legacy=unlimited branch; no static 4-entry plan catalog (Starter 250/₹999, Growth 1000/₹2999, Pro unlimited/₹6999, Enterprise)
- **Owner UI:** no usage banner (`OwnerDashboardClient.tsx` has none), no overage line, no plan page under `src/app/admin/`, no billing-month progress
- **Renewal:** `-3d` grace logic exists (`src/lib/license.ts:5,65-67`) but no dashboard UPI reminder banner → PARTIAL
- **Statement:** no `base + extra×₹2.50` math anywhere (grep `2.50|overage` = 0 in `src/`)
- **Tests:** zero quota/overage/IST-boundary tests

Rough effort: **3–4 days** (license payload + metering action + catalog + owner UI + statement + tests).

---

## 3. Template / Debranding / Clone Readiness (specs: `delivery-todp.md`, `README.md`, `docs/DEPLOY-CHECKLIST.md`)

**Verdict: ~80% done, zero hard NOT-DONE items. Closest to ready.**

| Bucket | DONE | PARTIAL | NOT DONE |
|---|---|---|---|
| delivery-todp content items (22) | 14 | 8 | 0 |
| README 5-step clone flow | 5 | 0 | 0 |
| DEPLOY-CHECKLIST detail (15) | 15 | 0 | 0 |
| `08566eb` payment/cron wiring (6) | 5 | 1 | 0 |

Done:
- `config/restaurant.ts:6` env-driven identity, consumed by `layout.tsx:5,13`, `Header.tsx:6,16`, `Hero.tsx:6,68,78`, `CheckoutForm.tsx:14`, `OrderTracker.tsx:8` — 0 `Go4bite` hits in `src/`
- `capacitor.config.ts:4-8` and `electron/main.js:47,51,104,233` fully env-driven
- License on/off: `authActions.ts:58` blocks admin during `grace/locked`, `orderActions.ts:122` blocks only `locked`, 3-day grace, fail-open `license.ts:50,58` + 6h cache
- Test-mode safety: `src/proxy.ts:23,27` E2E triple-gate, `supabaseAdmin.ts:6` `requireEnv()` crash (no placeholder)
- Online-pay hide: `CheckoutForm.tsx:16-17,902` renders Pay button only if `NEXT_PUBLIC_RAZORPAY_KEY_ID` set; COD always visible
- Junk cleanup: password/issue/security/log/apk files all removed or ignored
- New payment work (`08566eb`) fully wired: `src/lib/paymentVerify.ts`, 3 cron routes with `CRON_SECRET` auth, `20260926000000_lock_client_privileges.sql` consistent with its tests
- Migrations neutral: 0 restaurant-specific values across 53 migrations; per-clone coords only via `docs/clone-config.sql:8-13`
- `TEMPLATE-DRIFT` gates pass (`electronConfig.test.ts:79`, `useBackgroundLocation.test.tsx:367`)

Remaining PARTIALs (polish, not blockers):
1. Settings file fragmentation — coords in `validation.ts:29`, fees in `pricing.ts:16`, identity in `config/restaurant.ts` (spec wants one file)
2. `OrderTracker.tsx:362,366,646` hardcoded `+91 98765 43210` phone fallback (only production debrand hardcode left) — **trivial fix**
3. `next.config.ts:45` dev LAN IPs remain (gated behind `!isProd` at `:94` — intentional, comment present)
4. Test-suite city/coord literals: ~6 files use `Gaya` + `24.79/85.01` fixtures — trivial rename
5. `reconcile-payments` cron 500s on COD-only clones (no Razorpay keys) — needs graceful skip guard
6. `TEMPLATE-DRIFT` coverage narrow (only 2 vectors gated) — worth adding a gate scanning for `919876543210`, `Gaya`, `go4bite`
7. No menu seed for fresh clones (0 categories on new DB; E2E self-seeds but operator flow doesn't) — needs `supabase/seed.sql` or doc step
8. Per-clone renames (`strings.xml`, `package.json` appId) manual with no verification script
9. License doc ambiguity: `clone-config.sql:21` inserts license row in clone DB, but `license.ts:38-41` reads central DB — docs should clarify

Rough effort to airtight: **~1–1.5 days** (menu seed + phone fallback + cron guard + drift gate + doc clarifications).

---

## Multi-tenant door status (informational)

- `restaurant_id` present: `addon_groups`, `taxes`, `restaurants` (license key) — `00000000000000_baseline.sql:37,115`, `20260918000000_license_table.sql:2`
- Absent: `orders`, `menu_items`, `categories`, `batches`, `riders`, `offers` — core path is one-restaurant-per-DB (matches clone-per-restaurant model)
- Nothing blocks a future shared-DB migration; no schemas fight it. Deferred per `todo.md:135-137`.

---

## Priority order (suggested)

1. **Trivial debrand fixes** (½ day): OrderTracker phone fallback, Gaya test fixtures, cron Razorpay-skip guard, settings-file consolidation
2. **Clone airtight** (1 day): menu seed, rename-verification script, broader `TEMPLATE-DRIFT` gate, license-doc clarification
3. **Settlement handshake** (2–3 days): migration → actions → owner UI → rider UI → realtime → tests
4. **Quota/credit system** (3–4 days): only when sales need it (spec explicitly deferred)

Health at time of report: `npm run test` 1231 passed/12 skipped (0 fail), `npm run lint` 0 errors/23 warnings, branch clean & pushed.
