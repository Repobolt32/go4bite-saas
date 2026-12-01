# manual_testing_simple.md — Every Test in Plain English

A simplified companion to `manual_testing.md`. Same test IDs, same order, but written as
"what this proves → what you do → what you should see".

**Priority tags:** P0 = must work or don't launch · P1 = important · P2 = good to know.
**Who runs it:** `[YOU]` = only a human can do it · `[AGENT]` = automated/agent can prove it · `[BOTH]` = split.

**A few words used below**
- **KOT** = kitchen order ticket (the slip the kitchen cooks from).
- **Webhook** = automatic message Razorpay sends our server ("payment captured", "refund done").
- **Cron** = a scheduled background job.
- **PWA** = the website installed like an app on a phone.
- **3DS** = the extra "verify with your bank" screen.
- **COD** = cash on delivery.
- **Sandbox / test mode** = fake Razorpay money. No real charges.

---

## Part 1 — Tests only a human can run

### A. Real Razorpay payments (test mode)

Setup once: use Razorpay **test keys**, confirm the checkout window says **Sandbox Mode**.
Test card: `4111 1111 1111 1111`, any future expiry, any CVV. Test UPI: `success@razorpay`.

**H-PAY-01 (P0) — Normal successful payment**
- Proves: paying online actually confirms the order.
- Steps: 1) Add items to cart. 2) Checkout, choose online payment. 3) Pay with the good test card.
- Pass if: you land on `Order Placed!` · the order in the DB is `confirmed` + `paid` · the cart is now empty · the tracking page opens.

**H-PAY-02 (P0) — Failed payment**
- Proves: a failed payment doesn't silently confirm the order.
- Steps: 1) Checkout again. 2) Pay with the failing card `4000 0000 0000 0002`.
- Pass if: you see `Payment failed` · order stays `created`/`pending` (not confirmed) · pressing retry works normally.

**H-PAY-03 (P1) — Close popup, then retry**
- Proves: retrying doesn't create a duplicate payment order.
- Steps: 1) Open the Razorpay popup. 2) Close it (ESC / X). 3) Immediately pay again with the same cart.
- Pass if: retry works with no error · the same `razorpay_order_id` is reused (check the order in Admin or SQL).

**H-PAY-04 (P1) — Close popup, change cart, then pay**
- Proves: editing the cart after abandoning a popup creates one clean new order.
- Steps: 1) Open popup, close it. 2) Change the cart (add/remove an item). 3) Pay.
- Pass if: a new order is created for the new cart · the first abandoned order auto-cancels within about 5 minutes.

**H-PAY-05 (P1) — Switch tabs mid-payment**
- Proves: the app handles "popup never answered" gracefully.
- Steps: 1) Open popup. 2) Switch to another browser tab and stay away a bit. 3) Come back.
- Pass if: you see `Payment was interrupted (no response from the payment window). No amount was charged — please try again.`

**H-PAY-06 (P2) — 3DS bank challenge**
- Proves: the extra bank-verification step completes and still pays the order.
- Steps: Pay with a card that triggers a 3DS challenge, finish the challenge.
- Pass if: challenge completes and the order becomes paid.

**H-PAY-07 (P2) — Payment method tabs render**
- Proves: all payment methods show up correctly in the popup.
- Steps: Open the popup and click through Netbanking / Wallet / UPI.
- Pass if: every tab loads and the UPI sandbox hint is visible.

---

### B. Real refunds

**H-REF-01 (P0) — Manual refund actually sends money back**
- Proves: "Mark Refunded" really calls Razorpay, not just changes a label.
- Steps: 1) Cancel a **paid** test order at stage 0, 1 or 2. 2) Admin → Cancelled Orders → `Mark Refunded`. 3) Open the Razorpay Dashboard → Payments.
- Pass if: the refund appears in the Razorpay dashboard · `payment_status` becomes `refunded` · the customer tracker says `has been refunded to your account.`

**H-REF-02 (P1) — Refund-pending resolves on its own**
- Proves: when payment lands just as the order is cancelled, the refund fixes itself without manual work.
- Steps: Get an order into "refund pending" (cancel right around capture time). Watch the success and tracking screens.
- Pass if: you see the amber `Refund in progress` message · the refund completes automatically · it shows in the Razorpay dashboard.

---

### C. Thermal printer + Electron desktop app

Setup once: printing only works in the Electron app. Run `npm run electron:dev` (or the packaged build).

**H-PRN-01 (P1) — App opens**
- Steps: Launch Electron.
- Pass if: it loads `/admin/orders` and the window title is `<RESTAURANT> — Owner Dashboard`.

**H-PRN-02 (P0) — Print KOT (kitchen slip)**
- Steps: On a `confirmed` or `preparing` order, press **KOT**.
- Pass if: slip prints with order number, items, `Delivery`, a 6-digit pickup code, and auto-cuts.

**H-PRN-03 (P0) — Print bill**
- Steps: On a `ready` or `out_for_delivery` order, press **Bill**.
- Pass if: the bill shows `TAX INVOICE` (when tax is on), CGST/SGST split, delivery fee, grand total, a payment line (`Pay on Delivery` / `Paid Online` / `Payment Pending`), and the footer.

**H-PRN-04 (P1) — Printer settings validation**
- Steps: Settings → Printer. Try wireless (IP) and wired (Windows printer name). Leave the field empty.
- Pass if: Save/Test are disabled while the field is empty · widths 32/35/42/48 can be picked.

**H-PRN-05 (P1) — Test print works / fails clearly**
- Steps: 1) Test Print with correct settings. 2) Test with a wrong IP. 3) Test with a wrong printer name.
- Pass if: correct → `Test slip sent to printer.` · wrong IP → `Printer offline at <ip>:9100 — check power, LAN cable/WiFi, and IP` · wrong name → `Printer "<name>" not reachable — check it is powered on and installed as a Windows printer`.

**H-PRN-06 (P2) — Invalid IP format**
- Steps: Enter IP `999.999.999.999`.
- Pass if: it passes the quick client check but fails at print time with a clear error. (Known soft validation — note it, don't fix here.)

**H-PRN-07 (P2) — Printing a cancelled order**
- Steps: Try to print a cancelled order (via a stale screen if you can reach one).
- Pass if: you see `Cannot print a cancelled order`.

**H-PRN-08 (P2) — Tax rate 0 fallback**
- Steps: Turn tax on but set GST rate to 0.
- Pass if: the bill falls back to the profile rate, then 5% — never 0%.

**H-PRN-09 (P2) — Discount bigger than subtotal**
- Steps: Bill an order where discount > subtotal.
- Pass if: you record what happens. Negative taxable amount currently has no guard — flag if the printout looks wrong.

**H-PRN-10 (P2) — New-order bell**
- Steps: Keep Electron open, place a new order. In dev, set `ELECTRON_BELL_TEST=1` to get a fake bell after 5 seconds.
- Pass if: the bell/tray badge notification fires.

**H-PRN-11 (P2) — Packaged build**
- Steps: `npm run electron:build`, then run the exe.
- Pass if: the app starts its own bundled local server (ready in about 15s), loads the dashboard, and closing the main window quits the app.

---

### D. Push notifications, PWA, real devices

**H-PSH-01 (P2) — Rider push notification**
- Steps: Open the rider dashboard in one tab; place a new order from another window.
- Pass if: a notification appears and clicking it focuses the rider tab. Record whether it navigates to the order (known: `PUSH_NAVIGATE` has no app handler, so it may not).

**H-PSH-02 (P2) — Android push via FCM**
- Steps: Build Android with `google-services.json` configured. Place an order.
- Pass if: the push arrives on the phone and tapping opens the app. Record deep-link behavior.

**H-PSH-03 (P2) — iOS install instructions**
- Steps: Open the customer site in iOS Safari.
- Pass if: the install prompt says `Tap Share, then "Add to Home Screen".`

**H-PSH-04 (P2) — Desktop install banner + snooze**
- Steps: Open the customer site in Chrome desktop (production build).
- Pass if: banner says `Get the <name> app` · dismissing it snoozes for 14 days (`localStorage` key `resto_install_snooze_v1`).

**H-PSH-05 (P2) — No banner on dev**
- Steps: Same thing on the dev server.
- Pass if: no install prompt appears (production-only).

**H-PSH-06 (P2) — Offline behavior**
- Steps: Install the PWA, go offline, reopen it.
- Pass if: you get the browser's offline error. No offline cache exists — this is known; just confirm it.

**H-PSH-07 (P1) — Real phone GPS delivery**
- Steps: Order to your real address and run the rider flow on a real phone at the door.
- Pass if: delivery confirmation works with real GPS. (Automated tests fake coordinates — this is the real-world check.)

---

### E. Production, deploy, clone

**H-DEP-01 (P0) — Nightly jobs run**
- Steps: The day after deploying to Vercel, check `cron_heartbeats` (or logs).
- Pass if: `recover-refunds` ran at 05:30 IST, `reconcile-payments` at 06:30, `returns-sla` at 07:30, `reconcile-webhook-events` at 08:30.

**H-DEP-02 (P0) — Production license works**
- Steps: On production with the deployed `NEXT_PUBLIC_RESTO_ID`, place an order and log in as admin.
- Pass if: both work and the grace banner appears near expiry.

**H-DEP-03 (P2) — Access over plain HTTP**
- Steps: From another device, open admin at `http://<LAN-IP>:3000`.
- Pass if: login silently fails or the session won't stick (`__Host-` cookies need HTTPS/localhost). Document this for restaurant owners.

**H-DEP-04 (P1) — Full clone boots**
- Steps: `npm run clone -- <slug>`, then `cd ../go4bite-<slug>`, then `npm run dev`.
- Pass if: clone boots and you can log in with the password the CLONE script printed (NOT the one the setup screen showed — see C-LIC-03).

**H-DEP-05 (P1) — Clone is clean of template defaults**
- Steps: In the clone, run `npm run verify:clone`, then the deploy checklist.
- Pass if: no template default values are detected.

Optional: `npm run test:license` (=LIC-014) if a central service key is configured.

---

## Part 2 — Money & trust workflows (must pass before launch)

These are grouped by what breaks if they fail. Most are `[AGENT]` — the point is to understand **why** each one matters.

### Money coming in (charging customers)

**C-MONEY-01 — Payment confirms the order** `[BOTH]`
- Why: broken = customer paid but the kitchen never cooks. Worst bug possible.
- Agent checks: webhook `payment.captured` path, signature check, duplicate-safe resend, reviving an auto-cancelled order.
- You check: H-PAY-01 with the real popup, end to end.

**C-MONEY-02 — Customer pays exactly the quoted amount** `[BOTH]`
- Why: overcharge = refunds + anger; undercharge = you lose margin.
- Agent checks: server recomputes everything, price-change popup, amount mismatch → `requires_refund`, client totals ignored.
- You check: the amount in the Razorpay popup equals the checkout total (H-PAY-01).

**C-MONEY-03 — Never duplicate a charge or order** `[AGENT]`
- Why: double-click or resubmit shouldn't bill twice.
- Checks: double-click submit, refresh mid-submit, resubmit after success, replay a webhook — all must produce exactly ONE order/charge.

**C-MONEY-04 — Late payment after auto-cancel isn't lost money** `[AGENT]`
- Why: if the cron cancelled the order but the customer paid anyway, the money must not vanish.
- Rule: auto-cancelled → order revived as paid+confirmed · customer-cancelled → flagged `requires_refund`.

**C-MONEY-05 — Razorpay keys point at the right account** `[AGENT]`
- Why: wrong keys = money goes to someone else (or nowhere).
- Checks: dashboard saved keys override env vars · "Remove saved keys" restores env keys.

### Money going out (refunds)

**C-REFUND-01 — Cancelling a paid order refunds automatically** `[BOTH]`
- Why: stuck refund = angry customer + support burden.
- Agent checks: cancel at each stage triggers `executeRefund`; failures queue for the recovery cron.
- You check: H-REF-01 — money visible in the Razorpay dashboard.

**C-REFUND-02 — Refund amount equals the promised amount** `[AGENT]`
- Why: too much = lost margin; too little = broken trust.
- Check: the UI preview equals the stored `cancellation_refund_amount`. Stage math: stage 0 = full, stages 1/2 = total − fee, stage 3 = total − fee − delivery.
- Known GAP-002: stage-3 text claims GST is kept but the code doesn't deduct it. Verify the actual number, not the wording.

**C-REFUND-03 — Stage-3 refund released after the return is resolved** `[AGENT]`
- Why: customer cancels at the door → refund is HELD until the food is handed back. If the release breaks, the refund is stuck forever.

**C-REFUND-04 — Recovery sweep retries failed refunds** `[AGENT]`
- Check: force a refund failure, backdate it 30+ minutes, call `/api/cron/recover-refunds` — it must retry and close the refund.

**C-REFUND-05 — Undo refund can't double-refund** `[AGENT]`
- Known GAP-010: Undo can leave `payment_status='refunded'` while `refund_status='pending'`.
- Check: if Undo can trigger a second real refund via the provider, that's P0.

**C-REFUND-06 — Auto-cancelled paid orders flagged for full refund** `[AGENT]`
- Check: cron cancels a paid confirmed order → `requires_refund` for the full amount (stage 0), not marked `failed`.

### Rider money (settlements)

**C-RIDER-01 — Delivered order credits the rider once, exact slab** `[AGENT]`
- Why: underpay = riders quit; double-credit = leak.
- Check: deliver, then re-deliver (must be idempotent); verify `total_deliveries` / `total_earnings`.

**C-RIDER-02 — Weekly settlement math, no double settle** `[AGENT]`
- Check: delivered + cancelled-leg + returned-leg − penalties = amount due · settling twice only pays the delta · the "settled" badge appears when |balance| ≤ ₹0.01.

**C-RIDER-03 — Penalties and force-closed legs settle correctly** `[AGENT]`
- Check: a returned leg is paid only if marked `returned` · a force-closed leg is unpaid but its penalty applies · settlement is blocked if earning/distance is missing.

**C-RIDER-04 — COD flips to paid on delivery** `[AGENT]`
- Check: delivered COD order → payment `paid`. Known design gap: COD cash is NOT netted in the rider's settlement ledger — the rider hands cash over offline. Confirm this behavior is acceptable.

**C-RIDER-05 — Admin force-deliver does NOT pay the rider** `[AGENT]`
- Known GAP-011: admin marking delivered skips rider credit and proof. If used by accident, the rider loses pay. Verify and decide if that's acceptable.

### Pricing integrity

**C-PRICE-01 — Server is the only price authority** `[AGENT]`
- Check: tamper with client totals, stale cart prices, menu changes mid-checkout → server rejects or recomputes; the price-change popup is honest.

**C-PRICE-02 — Offers can't over-discount** `[AGENT]`
- Check: max one discount + one free delivery · caps respected (the ₹50-not-₹60 case) · threshold boundary at ₹199/₹200 · UI allows 100% but the server must reject it (GAP-007).

**C-PRICE-03 — Fees and GST math exact** `[AGENT]`
- Check: delivery slabs at 2/3/5 km · the 0.01 km near-store quirk · GST only on (subtotal − discount) · delivery not taxed.

**C-PRICE-04 — Business gates hold server-side** `[AGENT]`
- Check: minimum order, delivery radius, delivery-off, closed hours — each must be blocked by the SERVER, not just the UI.

### Order integrity (food handover)

**C-ORDER-01 — Pickup code can't be brute-forced** `[AGENT]`
- Check: 5 wrong attempts → 120s lockout · the code only exists while preparing/ready · it's closed on cancel/dispatch. Wrong handover = lost food.

**C-ORDER-02 — Delivery proof enforced, overrides audited** `[AGENT]`
- Check: GPS >200 m away is blocked · missing pickup proof is blocked · owner override needs a reason + proof · every bypass is stamped `manual_dispatch`.

**C-ORDER-03 — Two riders can't hold one order** `[AGENT]`
- Check: race two accepts → one winner, the loser gets the exact expected error.

**C-ORDER-04 — Rapido stuck orders auto-complete after 2h** `[AGENT]`
- Risk: this marks `delivered` and COD `paid` WITHOUT delivery proof. Verify that's intended and 2 hours is the right window.

**C-ORDER-05 — Auto-cancel timing vs owner acceptance (COD too)** `[BOTH]`
- Known GAP-001: unaccepted COD orders also auto-cancel after 5 minutes.
- Agent checks the cron triggers. You run the real 5-minute experience with a busy kitchen and decide if 5 minutes is enough.

**C-ORDER-06 — Cancel preview equals the real refund, every stage** `[AGENT]`
- Check: the `₹X refund if you cancel now` number matches the refund stored in the DB exactly.

**C-ORDER-07 — Customer-facing pages are honest** `[AGENT]`
- Check: success page, amber refund-pending state, cancelled tracker text, help form.
- Known GAP-003: `/checkout/success` with no `order_id` still shows success — verify this.

**C-ORDER-08 — Tracking works on the ordering device, fails gracefully elsewhere** `[BOTH]`
- Known GAP-013: no OTP; a new device or incognito shows `Order Not Found`; phone recovery is disabled by design.
- Agent verifies the messages. You decide if your customers can live with this.

### Security & trust

**C-SEC-01 — Admin area is actually locked** `[AGENT]`
- Known GAP-006: `/admin/menu`, `/admin/riders`, `/admin/reports`, `/admin/settlements`, `/admin/plan` render without login (menu even lists all dishes).
- Check: all writes must fail, and no data leaks beyond the public menu.

**C-SEC-02 — Webhook forgery impossible** `[AGENT]`
- Check: missing/invalid signature → 400 · replayed event IDs are deduped · malformed JSON rejected. A forged `payment.captured`/refund event = direct theft.

**C-SEC-03 — Sessions die on logout / password change / deactivation** `[AGENT]`
- Known GAP-009: the change-password screen says other sessions stay alive, but the server actually kills them.
- Check: test both directions using two browsers.

**C-SEC-04 — Rate limits stop brute force and spam** `[AGENT]`
- Check: admin login 5/min · rider login 5/min · quotes 10/min · orders 10/min · pickup attempts limited · location 12/min.

**C-SEC-05 — Database locked against anonymous access** `[AGENT]`
- Check: RPC execution revoked · secrets tables unreadable · tracking views blocked.

**C-SEC-06 — Secrets never reach the browser** `[AGENT]`
- Check: payment settings masked · no secret in any client payload · `onboarding/<slug>.json` sanitized.

### Your revenue (template owner)

**C-LIC-01 — Locked license really blocks ordering** `[AGENT]`
- Check: set central license `active=false` → checkout locks, the order API errors, admin login is blocked.

**C-LIC-02 — No free-forever loophole** `[AGENT]`
- Known GAP-015: a blank `plan_expiry` fails open → orders allowed forever.
- Also: if the central service is unreachable, there's a 6-hour grace window, then it locks.

**C-LIC-03 — Owner can always log in after onboarding/clone** `[BOTH]`
- Known GAP-016: the setup-screen password is NOT saved unless `CLONE_ADMIN_PASSWORD` is set. An owner locked out at launch is a disaster.
- Agent verifies the two passwords differ. You do the H-DEP-04 clone login.

---

## Suggested hands-on order

1. **H-PAY-01/02/03/05** (20 min) — payment in, failure, retry.
2. **H-REF-01/02** (15 min) — refunds visible in the Razorpay dashboard.
3. **H-PRN-01→05** (30 min) — Electron + printer.
4. **C-ORDER-05** — place a COD order, ignore it, feel the 5-minute auto-cancel.
5. **H-PSH-07** — one real-phone GPS delivery.
6. **H-DEP-04/05** — clone boot + `verify:clone`.
7. **H-DEP-01/02** after the first deploy — crons + license in production.
