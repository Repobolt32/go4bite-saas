# HANDOFF — green the 6 new E2E specs (go4bite)

Repo: `E:\desktop\go4bite\go4bite-code` · Session date: 2026-11-24 · Do NOT commit anything.

## Goal

Execute and green the six never-run Playwright specs in `src/tests/e2e/`:
`e2e-payment-edge`, `e2e-refund-paths`, `e2e-webhook-integrity`, `e2e-order-integrity`, `e2e-rider-money`, `e2e-security-anon`.
Iterate on **selector drift only**. Never weaken assertions to force green. If a real product bug surfaces, keep the test failing, capture the exact assertion diff, report it, and continue.

## Operating protocol (non-negotiable)

1. **One spec at a time, serial:** `npx playwright test --project=e2e-src --no-deps src/tests/e2e/<file> --workers=1`
   - `--no-deps` is mandatory: without it the `e2e-serial-global` dependency (18 tests) also runs. CLI file filters do not exclude dependencies.
   - webServers auto-start on :3000/:3001/:3002 via `playwright.config.ts`; they shut down after each run.
2. **Order:** payment-edge → refund-paths → webhook-integrity → order-integrity → rider-money → **security-anon LAST and SOLO** (it bumps the global admin session epoch and revokes other specs' admin tokens).
3. **Never run the full suite.** Never touch smoke specs.
4. **Evidence before claims:** on every red, dump the live DOM/screenshot before changing anything. Do not guess selectors from memory.
   - Live iframe: `page.frames().find(f => f.url().includes('razorpay'))` and `frame.evaluate(...)` dumps.
   - Full-page screenshot: `page.screenshot({ path: 'test-results/<name>.png' })`.
5. **Flake vs bug:** if a red looks timing-related, prove it — rerun the single test. Deterministic red = keep it red and report; passing rerun = record as flake with the evidence (log lines).
6. **No assertion weakening.** Fixing waits/polling is allowed (it removes races); changing expected values, regexes, or skipping tests is not (except the built-in self-skips already in the spec).
7. **Cleanup:** each spec owns and deletes its synthetic rows (in-test + `afterAll`). Verify cleanup ran (no leftover rows for its phones/ids). If a test fails mid-way, delete its seeded rows manually.
8. **Time budget:** pickup/auto-cancel tests wait on live pg_cron (~30s tick); keep the built-in 150s polls, don't shorten them.
9. `.planning/` read-only. `src/lib/razorpay.ts` + auth code need approval before edits. Never delete/move files without user confirmation (the temp debug specs below are the exception — they were created this session and must be deleted).
10. Read `AGENTS.md`; TS strict, no `any`, minimal diff.

## Environment facts

- `.env` already has: `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_PASSWORD`, `JWT_SECRET`, `NEXT_PUBLIC_RAZORPAY_KEY_ID`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `CRON_SECRET`, `NEXT_PUBLIC_RESTO_LAT/LNG`, `GOOGLE_MAPS_API_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`. `.env.e2e` overlays test keys. Keys are `rzp_test_*`.
- Playwright chromium was installed this session (`npx playwright install chromium`). If a new machine complains about `chromium_headless_shell-*`, run that.
- admin infra: `admin_session_state.token_version = 1` (id `global`, unchanged for weeks). Admin JWT minted by `src/tests/e2e/authTokens.ts` (HKDF from `JWT_SECRET`, aud `go4bite:admin`, includes `token_version`).
- 3000 sets `E2E_MODE`/`E2E_ALLOWED` (admin auth bypass for pages); 3001 is keyless-map build; 3002 is drill build.

## Status per spec

### 1. e2e-payment-edge.spec.ts — DONE, 5/5 PASS (~3.9 min serial)

Verified result: `H-PAY-01 PASS, H-PAY-02 PASS, H-PAY-03 PASS, C-PAY-04 PASS, H-PAY-05 PASS`. No product bugs.

Live **Razorpay Checkout v2** facts (verified by DOM dumps + screenshots):
- Iframe URL contains `api.razorpay.com`; method rows are `[role="button"][data-testid="card"|"upi"|"recommended"|"emi"|"netbanking"|"wallet"]`. Accessible names include card-network img alts, so `getByRole('button', {name:/^Cards$/})` fails — use the data-testid.
- Card inputs: `input[name="card.number"]` (tel), `input[name="card.expiry"]`, `input[name="card.cvv"]`, `input[name="card.name"]` (prefilled), `input[name="email"]` placeholder `Enter Email` (empty, **required**, may only exist for some BINs — fill it if visible). Submit is exactly **Continue**.
- Success card: `4111 1111 1111 1111`, exp `12/30`, cvv `123`, email `e2e-payment-edge@example.com`.
- After Continue, a demo-bank page shows `Success` / `Failure` buttons (popup or a frame — the helper scans both). Clicking **Failure** with `4000 0000 0000 0002` yields the "Payment could not be completed — International cards are not supported" pane (account config quirk; the card is still the documented failing card, and the test's assertions hold).
- Closing the modal: `[data-testid="checkout-close"]` opens a confirmation ("Are you sure you want to exit?") with **`Yes, exit`**. When the failure pane is up, its own X (`button.absolute.right-2.top-2`) is on top of checkout-close. Robust sequence implemented in H-PAY-02: click pane X if visible → wait for `Yes, exit` → else click checkout-close → then `Yes, exit`.
- Retry after dismiss reuses the same order + same `razorpay_order_id` (server log: `IDEMPOTENCY: Reusing existing RP ID ...`).
- **UPI retry is NOT automatable on live checkout v2:** selecting UPI shows QR-only (no VPA input, no "Apps & UPI ID"). H-PAY-02 therefore retries with the success **card**; the test title was changed to "…card retry completes the same order". Flag this deviation in the report. (`razorpay-upi-payment.spec.ts` has the same stale selector; out of scope — untouched.)

Edits already made to this spec (do not undo):
- Card tab → `frame.locator('[role="button"][data-testid="card"]')` (3 places).
- Card submit → `frame.getByRole('button', { name: 'Continue', exact: true }).last()`.
- Email fill after cvv (if visible).
- Helpers: `submitCard(page, frame, bankResult)` (Continue → maybe-later → popup/frame scan for Success/Failure) and `payWithCard(...)` (fills card then `submitCard`).
- H-PAY-02 exit sequence described above; H-PAY-03/04 use polls (`readRzpCalls >= 1` before second pay, `ordersByPhone >= 1` before re-adding cart, etc.).
- H-PAY-03/04 stub the Razorpay SDK with `page.route('https://checkout.razorpay.com/**')`; the fake `window.Razorpay` fires `modal.ondismiss` after 300ms; server-side RP order creation is real.

Observation (not asserted): C-PAY-04 logs `[generateRazorpayOrder] DB FAILURE: Failed to trace RP Order ID to DB` + client "Failed to generate payment link", yet both orders end `created/pending` and the test passes. Watch for flakiness; don't "fix" without evidence.

### 2. e2e-refund-paths.spec.ts — 2 PASS, 1 FAIL (product candidate), 1 not run

- **C-REFUND-01 PASS** (rerun; 8.2s). First full run failed at line 151: after the undo click the DB stayed `refunded` (`Expected "pending"` / `Received "refunded"`). Server log shows `[updateRefundStatus] ENTRY ... "pending"` then the action returned in 37ms with **no** `Updating DB`/`FAILURE` line — the only silent early return is `verifyAdminSession()` (`src/app/actions/orderActions.ts:1446-1449`). Most plausible cause: `getAdminTokenVersion()` (`src/lib/auth.ts:41-53`) returns `0` on any DB error → token_version 1 ≠ 0 → Unauthorized, silently. Rerun passed; epoch row never changed. Treat as transient fail-closed flake, record it, do not modify the test.
- **C-REFUND-03 PASS** (exposed gap: online pending + payment id → mark refunded skips provider refund; `payment_status` stays `pending`).
- **C-REFUND-02 FAIL — PRODUCT CANDIDATE, keep red.** Real evidence row found in live DB:
  - order `44136412-8a8d-44db-8b3c-51af82522ad4`, `cancellation_stage = 3`
  - `Expected: 41000` (stored `refunded_amount` = ₹410.00 × 100)
  - `Received: 39877` (`resolveStageRefundAmountPaise` with `storedRefundRupees=410`, `payment.amount`, `payment.fee`, `alreadyRefundedPaise=0`, stage 3)
  - diff = 1123 paise = the provider fee. Formula (`src/lib/refundAmount.ts`): stage 3 refunds = entitlement − provider fee (Razorpay retains the fee).
  - **Next step before deciding bug vs test assumption:** determine what `refunded_amount` is supposed to store. Writes happen in `src/lib/refundExecution.ts` / `refundRecovery.ts` / `webhookHandlers.ts` (values often `amountRefunded / 100` from Razorpay). Check the order row's `cancellation_refund_amount`, `refunded_amount`, `razorpay_payment_id`; query Razorpay `/payments/{id}` **and** `/payments/{id}/refunds` (test mode) to see whether the actual refund was ₹410 or ₹398.77 (and when). Check `git log -S resolveStageRefundAmountPaise -- src/lib/refundAmount.ts` to see whether fee-netting postdates this order. If the row predates the current invariant, the test's blanket scan over the newest 10 evidence rows may be over-strict for legacy data — raise this with the user; do not just change the assertion.
- **C-REFUND-04** not yet run (serial `describe` aborts after a failure). It seeds a `cancelled` and a `delivered` row both `payment_status='refund_processing'`, POSTs `/api/cron/recover-refunds` with `x-cron-secret`, expects `held>=1`, `reverted>=1`, then `requires_refund` / `paid`.

### 3–5. Not started

`e2e-webhook-integrity`, `e2e-order-integrity`, `e2e-rider-money`. Known expected iteration targets from the user:
- 5th wrong pickup attempt message wording — spec asserts `/incorrect|too many/`.
- Live `auto_reject_minutes` is **5** (repo default is 30) — specs read it from `restaurant_settings` at runtime; never hardcode.
- Webhook flood test may hit 429 earlier than 121 posts (shared 120/min bucket) — "some 429 seen" is acceptable.
- Pickup/auto-cancel tests depend on live pg_cron ~30s tick; 150s polls are intentional.

### 6. e2e-security-anon.spec.ts — LAST and SOLO

Never run in the same invocation as other specs or while others are mid-flight: it bumps the global admin session epoch.

## Cleanup do-before-final-report

Delete the debug specs created this session (untracked; safe to delete, user pre-approved this cleanup):
`src/tests/e2e/_debug-close.spec.ts`, `_debug-card-email.spec.ts`, `_debug-payment.spec.ts`, `_debug-payment2.spec.ts`, `_debug-payment3.spec.ts`.
Also leave `.kiro/*` deletions alone (pre-existing working-tree state).

## Final report format

Per test: `manual_testing.md` ID → **PASS / FAIL(product) / FAIL(selector-fixed) / BLOCKED(reason)**. Paste the exact assertion diff for any product failure. Flag every test that had to be modified to run at all (already: H-PAY-02 retry mechanism + title). Include per-spec cleanup verification.
