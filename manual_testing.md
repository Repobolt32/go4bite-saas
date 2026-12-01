# manual_testing.md — Must-Test With Your Hands + Critical Money/Trust Flows

Companion to `docs/MANUAL-TEST-PLAN.md` (test IDs map back to it). Two parts:

1. **Part 1** — the ~32 tests only a human can run (real payment popups, refunds, printers, devices, deploy).
2. **Part 2** — critical workflows that lose **money** or **trust** if broken. All of them are must-pass before you take a single real order — each is tagged who tests it: `[AGENT]` I execute it · `[YOU]` you must · `[BOTH]` I verify app-side, you verify provider/hardware side.

Tick `- [ ]` as you go. Failures → defect log in the main plan.

---

## Part 1 — Tests ONLY you can run (~32)

### A. Real Razorpay payments — test mode (7)

You do these because the Razorpay popup is a cross-origin window automation can't drive reliably. Use test creds: card `4111 1111 1111 1111`, any future expiry/CVV; UPI `success@razorpay`. Confirm checkout shows `Sandbox Mode` first.

- [ ] **H-PAY-01** (P0) (=PAY-001) Place an online order, pay with test card. **Expected:** success page `Order Placed!`; DB order `confirmed` + `paid`; cart cleared; tracker reachable.
- [ ] **H-PAY-02** (P0) (=PAY-002) Pay with failing test card (`4000 0000 0000 0002`). **Expected:** `Payment failed` message; order stays `created`/`pending`; retry works.
- [ ] **H-PAY-03** (P1) (=PAY-003) Open popup, press dismiss/ESC, immediately retry same cart. **Expected:** no error; SAME `razorpay_order_id` reused (check Admin → order or SQL).
- [ ] **H-PAY-04** (P1) (=PAY-004) Dismiss, then CHANGE the cart, pay. **Expected:** new order created; abandoned first order auto-cancels within ~5 min.
- [ ] **H-PAY-05** (P1) (=PAY-005) Open popup, switch browser tab mid-payment, return. **Expected:** `Payment was interrupted (no response from the payment window). No amount was charged — please try again.`
- [ ] **H-PAY-06** (P2) (=PAY-010) Pay with a 3DS-challenge card. **Expected:** challenge completes → order paid.
- [ ] **H-PAY-07** (P2) (=PAY-012) Open popup and inspect payment method tabs (netbanking/wallet/UPI). **Expected:** all render; UPI sandbox hint visible.

### B. Real refunds (2)

- [ ] **H-REF-01** (P0) (=CAN-016) Cancel a PAID test order (stage 0–2), then Admin → Cancelled Orders → `Mark Refunded`. **Expected:** provider refund executes; `payment_status → refunded`; open Razorpay Dashboard → Payments → the refund appears there. Then check the customer-side tracker shows `has been refunded to your account.`
- [ ] **H-REF-02** (P1) (=PAY-009) Get an order into refund-pending (cancel just before/after capture) and watch the success/tracker screens. **Expected:** amber `Refund in progress` / queued copy, and refund lands automatically (no manual action) — confirm in Razorpay dashboard.

### C. Thermal printing + Electron desktop (11)

Browser cannot print — Electron only. Run `npm run electron:dev` (dev) or the packaged build.

- [ ] **H-PRN-01** (P1) (=PRN-002) Launch Electron app. **Expected:** loads `/admin/orders`; window title `<RESTAURANT> — Owner Dashboard`.
- [ ] **H-PRN-02** (P0) (=PRN-003) On a `confirmed`/`preparing` order press **KOT**. **Expected:** slip prints with order no, items, `Delivery`, 6-digit pickup code, auto-cut.
- [ ] **H-PRN-03** (P0) (=PRN-004) On a `ready`/`out_for_delivery` order press **Bill**. **Expected:** `TAX INVOICE` (if tax on), CGST/SGST split lines, delivery fee, grand total, payment line (`Pay on Delivery` / `Paid Online` / `Payment Pending`), footer.
- [ ] **H-PRN-04** (P1) (=PRN-005) Settings → Printer: try wireless (IP) and wired (Windows printer name); leave field blank. **Expected:** Save/Test disabled while blank; widths 32/35/42/48 selectable.
- [ ] **H-PRN-05** (P1) (=PRN-006) Test Print with correct config, then with wrong IP / wrong printer name. **Expected:** `Test slip sent to printer.` vs `Printer offline at <ip>:9100 — check power, LAN cable/WiFi, and IP` / `Printer "<name>" not reachable — check it is powered on and installed as a Windows printer`.
- [ ] **H-PRN-06** (P2) (=PRN-007) Enter IP `999.999.999.999`. **Expected:** passes the client check, fails at print time with a clear error (known soft validation — record).
- [ ] **H-PRN-07** (P2) (=PRN-008) Try printing a cancelled order (directly via stale UI if reachable). **Expected:** `Cannot print a cancelled order`.
- [ ] **H-PRN-08** (P2) (=PRN-009) Enable tax with GST rate 0. **Expected:** bill falls back to profile rate, then 5% — not 0%.
- [ ] **H-PRN-09** (P2) (=PRN-010) Bill with discount larger than subtotal. **Expected:** record behavior (negative taxable has no guard — flag if printed wrong).
- [ ] **H-PRN-10** (P2) (=PRN-011) New order arrives while Electron runs. **Expected:** bell window/tray badge notification; with `ELECTRON_BELL_TEST=1` in dev a fake order rings after 5s.
- [ ] **H-PRN-11** (P2) (=PRN-012) Packaged build (`npm run electron:build` → run exe). **Expected:** app starts its bundled local server (15s readiness), loads dashboard; closing main window quits app.

### D. Push notifications, PWA, real devices (7)

- [ ] **H-PSH-01** (P2) (=PSH-005) Rider dashboard open in a browser tab; trigger a new order from another window. **Expected:** notification appears; clicking it focuses the rider tab. **Record:** whether it actually navigates to the order (known: `PUSH_NAVIGATE` has no app handler — navigation may not happen).
- [ ] **H-PSH-02** (P2) (=PSH-006) Android build with FCM config (`google-services.json`). **Expected:** order push arrives on device; app opens on tap. **Record:** deep-link behavior.
- [ ] **H-PSH-03** (P2) (=PSH-007) Customer site on iOS Safari. **Expected:** install prompt shows `Tap Share, then "Add to Home Screen".`
- [ ] **H-PSH-04** (P2) (=PSH-008) Chrome desktop customer site (production build). **Expected:** install banner `Get the <name> app`; dismiss → snoozed 14 days (localStorage `resto_install_snooze_v1`).
- [ ] **H-PSH-05** (P2) (=PSH-009) Same on dev server. **Expected:** NO install prompt (production-only) — confirm.
- [ ] **H-PSH-06** (P2) (=PSH-010) Install PWA, go offline, reopen. **Expected:** browser offline error (no offline cache — known limitation, just confirm).
- [ ] **H-PSH-07** (P1) Real phone GPS sanity: place order to your real address; rider flow on a real phone at the door. **Expected:** delivery confirm works with real GPS (agent tests use faked coordinates — this is the reality check).

### E. Production / deploy / clone (5)

- [ ] **H-DEP-01** (P0) (=CRN-010) After deploying to Vercel: next day check `cron_heartbeats` (or logs) — `recover-refunds` 05:30 IST, `reconcile-payments` 06:30, `returns-sla` 07:30, `reconcile-webhook-events` 08:30 all ran.
- [ ] **H-DEP-02** (P0) (=LIC-012) Production license: order + admin login work with the deployed `NEXT_PUBLIC_RESTO_ID`; grace banner shows near expiry.
- [ ] **H-DEP-03** (P2) (=AUT-012) Open admin over plain `http://<LAN-IP>:3000` from another device. **Expected:** login silently fails or session won't persist (`__Host-` cookie needs HTTPS/localhost) — document for restaurant owners.
- [ ] **H-DEP-04** (P1) (=STP-011) Run the full clone: `npm run clone -- <slug>`, `cd ../go4bite-<slug>`, `npm run dev`. **Expected:** clone boots; log in with the password the CLONE script printed (NOT the one the setup screen showed — see C-LIC-03).
- [ ] **H-DEP-05** (P1) (=STP-012/013) In the clone run `npm run verify:clone` (strict pass), then the deploy checklist. **Expected:** no template defaults detected.

Optional: `npm run test:license` integration suite (=LIC-014) if central service key is configured.

---

## Part 2 — Critical money & trust workflows (must-pass before launch)

Failure of any of these = lost rupees or lost customer/owner trust. Every one must be explicitly verified, by me, by you, or both.

### Money-IN — charging customers

- [ ] **C-MONEY-01 — Payment actually confirms the order** `[BOTH]`
  Broken = customer paid, kitchen never cooks. Worst possible bug.
  → I verify: webhook `payment.captured` path, signature, idempotent resend, auto-cancel revival (PAY-006, WEB-007/009).
  → You verify: H-PAY-01 real popup end-to-end.
- [ ] **C-MONEY-02 — Customer pays exactly what was quoted** `[BOTH]`
  Overcharge = trust + refunds; undercharge = margin leak.
  → I verify: server recomputes everything, price-change modal (>₹0.005), webhook amount mismatch → `requires_refund`, client total ignored (PRC-008/009, WEB-008).
  → You verify: the paid amount in the popup equals the checkout total (H-PAY-01).
- [ ] **C-MONEY-03 — No duplicate charges / duplicate orders** `[AGENT]`
  → double-click, refresh mid-submit, resubmit after success, webhook event replay — all must produce ONE order/charge (COD-005..007, WEB-006).
- [ ] **C-MONEY-04 — Late capture after auto-cancel doesn't strand money** `[AGENT]`
  → pay an order the cron already cancelled: auto-cancelled → revived paid+confirmed; customer-cancelled → flagged `requires_refund` (PAY-006, WEB-009).
- [ ] **C-MONEY-05 — Razorpay keys point at the right account** `[AGENT]`
  Broken = money captured into someone else's/nowhere. Dashboard keys override env — verify override + `Remove saved keys` restores env keys (SET-009..011).

### Money-OUT — refunds

- [ ] **C-REFUND-01 — Cancelled paid order → refund actually executes, automatically** `[BOTH]`
  Stuck refund = angry customer + support load. → I verify: cancel stages trigger `executeRefund`; failures queue for recovery cron (CAN-011/018, CRN-003). → You verify: H-REF-01 money visible in Razorpay dashboard.
- [ ] **C-REFUND-02 — Refund amount = promised amount** `[AGENT]`
  Refund more than entitled = margin loss; less = trust breach. UI preview must equal stored `cancellation_refund_amount`; stage math: 0=full, 1/2=total−fee, 3=total−fee−delivery. **Known GAP-002: stage-3 copy claims GST retained but code doesn't deduct it — verify the actual number, not the copy** (CAN-003..005, GAP-002).
- [ ] **C-REFUND-03 — Stage-3 deferred refund is released after return resolution** `[AGENT]`
  Customer cancelled at the door → refund HELD until handback confirmed/force-closed. If that release breaks, refund is silently stuck forever (RET-006/009/010).
- [ ] **C-REFUND-04 — Recovery sweep retries failed refunds** `[AGENT]`
  → force a refund failure, backdate 30+ min, hit `/api/cron/recover-refunds` — must retry and close (CAN-018, CRN-003).
- [ ] **C-REFUND-05 — Undo refund can't double-refund** `[AGENT]`
  **Known GAP-010: Undo can leave `payment_status='refunded'` with `refund_status='pending'`** — verify exactly what happens; if it can re-trigger a second provider refund, that's P0 (CAN-017).
- [ ] **C-REFUND-06 — Auto-cancelled PAID orders are flagged for full refund** `[AGENT]`
  → cron cancels a paid confirmed order → `requires_refund` stage 0 full amount, not `failed` (LIF-014/015, DBI arms).

### Rider money — settlements

- [ ] **C-RIDER-01 — Delivered order credits the rider exactly once, exact slab** `[AGENT]`
  Underpay = riders quit; double-credit = leak. → deliver, re-deliver (idempotent), check `total_deliveries`/`total_earnings` (DLV-001/005, STM-001).
- [ ] **C-RIDER-02 — Weekly settle math + no double settle** `[AGENT]`
  → delivered + cancelled-leg + returned-leg − penalties = due; settle twice = delta only; settled badge at |balance| ≤ ₹0.01 (STM-001..003).
- [ ] **C-RIDER-03 — Penalties and force-closed legs settle correctly** `[AGENT]`
  → returned leg paid only if `returned`; force-closed leg unpaid but penalty deducted; blocked settle if earning+distance missing (STM-007/008, RET-007/009).
- [ ] **C-RIDER-04 — COD flips to `paid` on delivery; cash is rider's to hand over** `[AGENT]`
  → delivered COD order → payment `paid`. Note the known design gap: COD cash is NOT netted in settlement ledger — rider owes it offline. Confirm you accept this behavior (COD-008, DLV-001).
- [ ] **C-RIDER-05 — Admin force-delivered does NOT credit the rider** `[AGENT]`
  **Known GAP-011: admin marking delivered bypasses rider credit and proof** — if used accidentally, rider loses pay. Verify + decide if acceptable (LIF-023).

### Pricing integrity

- [ ] **C-PRICE-01 — Server is the only source of truth for prices** `[AGENT]`
  → tamper client totals, stale cart prices, menu change mid-checkout → server rejects/recomputes; price modal honest (PRC-009/010, GAP-005 qty-21).
- [ ] **C-PRICE-02 — Offers can't over-discount** `[AGENT]`
  → one discount + one free-delivery max; cap respected (₹50 not ₹60 case); threshold boundary ₹199/₹200; **UI allows 100% — server must reject (GAP-007)** (PRC-005..007, OFR-001/002).
- [ ] **C-PRICE-03 — Fees + GST math exact** `[AGENT]`
  → slab boundaries 2/3/5km, near-store 0.01km quirk, GST on (subtotal−discount) only, delivery untaxed (PRC-001..003).
- [ ] **C-PRICE-04 — Gates hold: min order, radius, delivery-off, closed hours** `[AGENT]`
  → each must block the SERVER, not just the UI (CHK-005..007, CHK-013/016).

### Order integrity — food handover

- [ ] **C-ORDER-01 — Pickup code can't be brute-forced** `[AGENT]`
  → 5 attempts → 120s lockout; code only exists preparing/ready; closed on cancel/dispatch (PCK-001..006). Wrong handover = food loss.
- [ ] **C-ORDER-02 — Delivery proof enforced + audited overrides** `[AGENT]`
  → GPS >200m blocked; no pickup proof blocked; owner override needs reason + proof; every bypass stamped `manual_dispatch` (DLV-001..004, DLV-007/008).
- [ ] **C-ORDER-03 — Two riders can never hold the same order** `[AGENT]`
  → race two accepts: one winner, loser gets exact error (BAT-003).
- [ ] **C-ORDER-04 — Rapido stuck orders auto-complete after 2h** `[AGENT]`
  **Risk to know: this marks `delivered` + COD `paid` WITHOUT delivery proof.** Verify it's intended and the 2h window is right (RAP-005).
- [ ] **C-ORDER-05 — Auto-cancel timing vs owner acceptance (COD included)** `[BOTH]`
  **Known GAP-001: unaccepted COD orders auto-cancel after 5 min too.** → I verify cron arms; you verify the real 5-min experience with a kitchen that's busy — decide if 5 min is enough (COD-003/004, LIF-014).
- [ ] **C-ORDER-06 — Cancel preview = actual refund, in every stage** `[AGENT]`
  → the `₹X refund if you cancel now` number must match the DB stored refund exactly (CAN-003..005).
- [ ] **C-ORDER-07 — Customer-facing outcome pages are honest** `[AGENT]`
  → success page, refund-pending amber state, cancelled tracker copy, help form. **Known GAP-003: `/checkout/success` without order_id still shows success — verify** (PAY-008/009, TRK-011/012, RAT-011).
- [ ] **C-ORDER-08 — Tracking works from the ordering device, breaks gracefully elsewhere** `[BOTH]`
  **Known GAP-013: no OTP; new device/incognito = `Order Not Found`; phone recovery disabled by design.** → I verify messages; you decide if your customers can live with it (TRK-002..004).

### Security & trust

- [ ] **C-SEC-01 — Admin surface is actually locked** `[AGENT]`
  **Known GAP-006: `/admin/menu`, `/admin/riders`, `/admin/reports`, `/admin/settlements`, `/admin/plan` render without login (menu even lists all dishes).** Writes must fail; verify no data exfiltration beyond public menu (AUT-002/011).
- [ ] **C-SEC-02 — Webhook forgery impossible** `[AGENT]`
  → missing/invalid signature 400; event-id replay deduped; malformed JSON rejected. A forged `payment.captured`/refund event = direct money theft (WEB-001..006).
- [ ] **C-SEC-03 — Sessions really die on logout / password change / deactivation** `[AGENT]`
  **Known GAP-009: change-password UI note says other sessions persist — server actually kills them.** Two-browser test both directions (AUT-006/007/014).
- [ ] **C-SEC-04 — Rate limits blunt brute force and spam** `[AGENT]`
  → admin login 5/min, rider login 5/min, quotes 10/min, orders 10/min, pickup attempts, location 12/min (AUT-003, CHK-023, COD-010, PCK-007, DLV-010).
- [ ] **C-SEC-05 — Database locked to anon** `[AGENT]`
  → RPC execute revoked, secrets tables unreadable, tracking views blocked (DBI-006..008).
- [ ] **C-SEC-06 — Secrets never reach the browser** `[AGENT]`
  → payment settings masked, no secret in any client payload, `onboarding/<slug>.json` sanitized (SET-010, STP-014).

### Your revenue (template owner)

- [ ] **C-LIC-01 — Locked license really blocks ordering** `[AGENT]`
  → central `active=false` → checkout lock + order server error + admin login block (LIC-003..005).
- [ ] **C-LIC-02 — No free-forever escape hatch** `[AGENT]`
  **Known GAP-015: blank `plan_expiry` → fail-open = orders allowed forever.** Also: unreachable central → 6h fail-open budget then locked (LIC-006/007, GAP-015).
- [ ] **C-LIC-03 — Owner can always log in after onboarding/clone** `[BOTH]`
  **Known GAP-016: setup-screen password is NOT persisted unless `CLONE_ADMIN_PASSWORD` set** — a restaurant owner locked out at launch = catastrophic trust. → I verify both passwords differ; you do H-DEP-04 full clone login (STP-006/011).

---

## Suggested order for your hands-on session

1. **H-PAY-01/02/03/05** (20 min) — payment in/out basics.
2. **H-REF-01/02** (15 min) — refund reality check in Razorpay dashboard.
3. **H-PRN-01→05** (30 min) — Electron + printer.
4. **C-ORDER-05 sanity** — place a COD order, ignore it, feel the 5-min auto-cancel.
5. **H-PSH-07** — one real-phone GPS delivery.
6. **H-DEP-04/05** — clone boot + verify:clone.
7. **H-DEP-01/02** after first deploy — crons + license on prod.
