# go4bite — Open Work Tracker

Last cleaned: 2026-10-31. Open work only. Previous security evidence log:
`git show 7216990:todo.md`. Phase 2 bug register: `batch_todo.md`.

**Rules of engagement:** localhost + throwaway Supabase + Razorpay **test** keys.
Never probe a live deployment. A fix needs a server-side proof — hiding a button
or adding a client flag is not a fix.

---

## Decisions (2026-10-29)

- **Customer URL:** print `https://go4bite.com/<slug>` on QR / visiting cards.
  Today: `302` redirect to `https://<slug>.go4bite.com/<rest>` with
  `Cache-Control: no-store`. v2 serves the path natively. Printed QR must never
  change → **slug is immutable after printing**.
- **Supabase (historical):** the old clone-per-restaurant plan used one project
  per clone. The SaaS target is one shared project/database with
  `restaurant_id` on every tenant-owned row (REPORT decision 1). Do not use the
  old "No shared DB" rule for new work.
- **Vercel:** Pro required — Hobby is non-commercial only.
- **Domain:** `go4bite.com` at Hostinger; DNS access available. Wildcard
  `*.go4bite.com` needs Vercel nameservers or `_acme-challenge` delegation.
- **Trial end:** keep the DB, never delete it. Build v2 after 3–4 accepted
  trials; do not wait for 10+ customers.
- **Maps keys:** browser key restricted to `go4bite.com`, `www`,
  `*.go4bite.com`, `go4bite.vercel.app`, localhost; Maps JavaScript API only.
  Server key: Routes API only, no referrers. Quotas/budget still to set.
- **COD-only trials:** Razorpay per-restaurant KYC is the blocker; do not
  promise online pay on day 1.
- **Delivery / rider payout pricing (2026-10-30, decided to update):** slab-based
  and owner-editable — ≤2 km ₹30, >2–3.5 km ₹40, >3.5 km ₹X/km. Replaces the
  current `calculateRiderEarning` formula (delivery fee + ₹2/km dead miles).
  Open: customer-fee coupling, beyond-3.5 km exact formula, dead miles/bonus,
  batch payout (tracked in P-7).

---

## P0 — Trial launch blockers

- [ ] **T-1 Redirect app on `go4bite.com`.**
  - [ ] Point `go4bite.com` at a small Vercel project (or the template).
  - [x] Resolve first path segment → restaurant deployment; `302` +
    `Cache-Control: no-store`.
  - [x] Reserved slugs: `admin`, `api`, `track`, `checkout`, `rider`, `setup`,
    `www`, `app`, `login`, `assets`.
  - [ ] Add `*.go4bite.com` wildcard DNS + cert (Hostinger → Vercel
    nameservers, or delegate `_acme-challenge`).
  - [ ] Add `<slug>.go4bite.com` to each clone's Vercel project.
- [x] **T-2 COD forced ON for trial clones.** `clone-lib` now writes
  `NEXT_PUBLIC_ENABLE_COD=true` by default (`enableCod: false` opts out).
- [ ] **T-3 Owner order alert when the admin tab is closed.** Today the bell
  needs an open tab or Electron (`admin/layout.tsx:177-207`,
  `BellNotification.tsx:37-58`). Decide: require Electron for trials, or add
  web push/email.
- [x] **T-4 Admin password reset for the operator.** `npm run reset-password --
  <slug>` upserts `owner_credentials` (`scripts/reset-password.mjs`); running it
  against a real DB is an operator step.
- [x] **T-5 `CRON_SECRET` + admin health banner.** Health banner polls
  `/api/health` every 5 min; clone checklist covers `CRON_SECRET`. Setting the
  Vercel secret is an operator step.
- [x] **T-6 Maps/coords validation at onboarding.** Missing Maps keys or
  `0,0` coords now fail validation; both keys are required in the form.
- [x] **T-7 Printer settings.** Connection + characters/line (32/35/42/48,
  default 48) + Test Print; hardware check is operator-only.
- [x] **T-8 Location edit in Settings.** Map pin + lat/lng saved to
  `app_settings`; checkout/order/distance read DB coords with env fallback.
- [x] **T-9 Track fix: verify + commit.** Committed as `a15bab2`
  (`getRecentOrdersForSession` / `recoverOrdersByPhone`, `RecentOrdersList`,
  `TrackRecoveryForm` are in the tree).
- [x] **T-10 Commit the uncommitted batch + tag a release.** Stale: the working
  tree is committed clean; tags `v0.1.0`, `apk-latest` exist. Re-tag only if a
  new cut is needed.
- [ ] **T-11 Google Maps quotas + budget alert.** Daily cap on Maps JavaScript
  + Routes; billing budget alert. Console step.
- [x] **T-12 Terms / Privacy pages.** Placeholder pages linked from checkout;
  legal approval is pending.

---

## P1 — Trial polish (non-blocking)

- [x] **P-1 LicenseLock hides the whole menu.** `HomeClient` now keeps the menu
  browsable with a banner; checkout still shows the full lock.
- [ ] **P-2 Delivery fee slabs + hours not editable.** Hardcoded
  `src/lib/pricing.ts`; `open_time/close_time` not exposed
  (`settingsActions.ts:36-75`).
- [x] **P-3 Online pay hidden with no explanation.** Checkout + admin now show
  "Online payment is disabled" when keys are missing.
- [x] **P-4 Razorpay webhook config check.** Returns `503` with a clear config
  reason for missing secret or tenant/credential failure.
- [ ] **P-5 No customer WhatsApp/SMS confirmation.** Success page only
  (`checkout/success/page.tsx:30-45`).
- [x] **P-6 Rider APK optional.** Browser `/rider/login` documented as the
  default in `docs/archive/DEPLOY-CHECKLIST.md`; APK needs `google-services.json` + FCM.
- [x] **P-7 Rider payout slabs (owner-editable).** Decided 2026-10-30:
  rider-only, ≤2 km ₹30, >2–3.5 km ₹40, >3.5 km per-km × total distance,
  no dead miles, no nightly bonus, batch = sum of both stops. Implemented by
  `docs/plans/2026-10-30-rider-payout-slabs-PLAN.md`.
- [ ] **P-8 Owner override for rider deliveries.** An owner cannot close a
  rider-assigned order today — `ownerActions.ts:397` refuses with
  `RIDER_SETTLES`; only the rider can, and the VC-5.2 gate refuses when the
  rider's GPS is stale/missing ("You are not at the delivery address",
  `riderActions.server.ts:32`, 200 m). Add an audited owner override
  (`delivery_override_at/by`, reuses `deliver_order`) so a rider physically at
  the door is never stuck, plus refresh `getCurrentPosition` on the Deliver tap.
- [ ] **P-9 Rider-shares-OTP pickup handover.** Current direction is
  owner-held: `PickupOtpPanel` shows the code and the rider types it into
  `TerminalView`. Flip it: the rider's app shows a pickup code and the owner
  verifies it before handover (industry pattern: StartMessaging/Zomato clones).
  No migration needed; new rider read + owner verify actions, swap both UIs,
  update vc-2.4/lifecycle/e2e tests. ~half day.

---

## P2 — Returns / payout hardening

- [ ] **R-4 Penalty / deduction.** Force-close pays `return_leg_earning` for
  `returned` and `force_closed` (`settlementActions.ts:159-165`). Add "Confirm
  with penalty" (reason required, deduct food cost, forfeit return-leg pay,
  persist in ledger).
- [ ] **R-5 Force-close evidence + escalation.** `forceCloseReturn`
  (`ownerActions.ts:1956-1987`) stores no reason/photo/notes. Require evidence;
  suspend after N force-closes.
- [ ] **R-6 Indefinite rider block.** Pending return blocks offers with no
  SLA/alert. Decide alerting / auto-escalation.
- [ ] **R-8 Payout rule review.** Cancelled-after-pickup pays `rider_earning`
  even if food is never returned; tie return-leg pay to resolved state.

---

## P3 — Security tracker

- [ ] **VC-1.1** Rotate leaked keys + purge git history (UNRUN).
- [ ] **VC-1.2** Verify installer artifact contains no credentials (UNRUN).
- [x] **VC-1.3** `.next/static` secret scan runs in CI
  (`scripts/scan-build-secrets.mjs`, after `npm run build`).
- [ ] **VC-4.5** Anon-key RLS/RPC probe — `rider_locations` anon read is a known
  exception; verify all privileged RPCs deny anon (UNRUN).
- [ ] **VC-OPEN-1** Apply `20261019000000_harden_dish_ratings.sql` to the live
  DB (deployment step).
- [x] **VC-OPEN-2** Rider logout now marks `is_online: false` in the same
  server-side update that bumps `token_version`, so a failed client write cannot
  leave the rider online.
- [x] Verified **P8** (push token scoping) and **P6** (`quoteOrder` license gate
  + 10/min per-IP limit) are already fixed. **P21** (Redis/Upstash limiter)
  remains deferred by owner decision (documented in `src/lib/rateLimit.ts`).

---

## Closed since last clean

- R-1, R-2, R-3, R-7 — `8ab80ae`.
- T-9 — `a15bab2`; T-10 — tree committed clean, tags exist.
- V-1..V-6, R-9 — `1190af6`, `3a8bc91`.
- BUG-1..BUG-10 — `c0f5cb0`, `7f7fbd5`.
- `cod-cancel-window.spec.ts` order — `added63`.

---

## Business invariants (must not weaken)

- **Money:** confirmed only with a collectable total; paid only on provider
  capture; refunded only on provider refund; COD paid only at delivery. A failed
  refund stays queued — never close an order as refunded below the entitlement.
- **Dispatch:** `out_for_delivery` requires verified pickup (or an explicit,
  audited owner bypass); `delivered` requires ownership + arrival proof; earnings
  move only with delivery or an owner-approved cancellation/return resolution.
- **Returns:** a rider with a pending handback gets no new work; only an owner
  confirm/penalty resolution clears it; a penalty deducts from payout and is
  persisted.
- **Identity/PII/Tenancy:** role-scoped tokens; no pre-accept customer PII; no
  anon PII/GPS; restaurant-specific values only via env / clone config.
