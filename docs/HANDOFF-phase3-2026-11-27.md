# Handoff: Phase 3 (Item 2: WhatsApp Confirmation & Signed Tracking Link) — COMPLETE

**Date:** 2026-11-27  
**Goal Reference:** `docs/plans/2026-11-27-backlog-2-4-PLAN.md`  
**Evidence Log:** `docs/plans/2026-11-27-backlog-2-4-EVIDENCE.md`  
**Status:** 100% COMPLETE & COMMITTED (All Tasks 3.1–3.5, VCs, and Production Build Green)

---

## 1. What Has Been Completed & Committed

### Phase 1 (Item 4: Handover Delivery Code) — 100% COMPLETE & COMMITTED
- Commits `aa733f8` through `6bc188d`. All 4 VCs (VC-4.1, VC-4.2, VC-4.3, VC-4.4) passed and verified with Class A mutation evidence in `docs/plans/2026-11-27-backlog-2-4-EVIDENCE.md`.

### Phase 2 (Item 3: Admin & Rider Sign-in Hardening) — 100% COMPLETE & COMMITTED
- Commits `b031830` through `f597701`.
- Durable multi-instance throttle (`auth_throttle`, `consume_auth_attempt`, `clear_auth_attempts`), password policy (12-128 chars, identity tokens check), HIBP k-anonymity breach check (`breachedPassword.ts`), Owner TOTP 2FA (`owner_totp`, `owner_recovery_codes`, `consume_totp_step`), challenge token (`go4bite:admin-totp`), TOTP settings UI, and Playwright E2E (`src/tests/e2e/admin-totp.spec.ts`).
- All 4 VCs (VC-3.1, VC-3.2, VC-3.3, VC-3.4) verified with passing runs and Class A mutation proofs recorded in `EVIDENCE.md`.

### Phase 3 (Item 2: WhatsApp & Tracking Link) — 100% COMPLETE & COMMITTED
- **T3.1 (Outbox Migration & Integration):** COMMITTED (`89d1bcd`).
  - Migration `supabase/migrations/20261127000003_whatsapp_outbox.sql` applied to live test DB.
  - RPCs `enqueue_whatsapp_confirmation`, `claim_whatsapp_outbox`, `finish_whatsapp_outbox` operational.
  - `src/types/database.types.ts` mirrors table and RPC schemas.
  - `src/tests/integration/whatsapp/outbox.test.ts`: 10/10 tests passed against test DB. VC-2.1 mutation proof recorded.
- **T3.2 (Consent at Checkout):** COMMITTED (`d5ec909`).
  - `src/components/CheckoutForm.tsx`: dynamic opt-in checkbox bound to customer phone.
  - `src/app/actions/orderActions.ts`: `createOrder` accepts `whatsapp_opt_in: boolean`, strictly `=== true`.
  - `src/tests/unit/actions/orderActions.consent.test.ts` (5/5 passed) & `src/tests/unit/components/checkoutConsent.test.tsx` (4/4 passed).
- **T3.3 (Worker, API Client, Cron, & Kicks):** COMMITTED (`53eb8d4`, `74670ff`).
  - `src/lib/money.ts`: Shared `formatINR` helper.
  - `src/components/OrderTracker.tsx`: Imports `formatINR` from `@/lib/money`.
  - `src/lib/jwtSecrets.ts`: Added `tracking` role (`ROLE_AUDIENCE.tracking = 'go4bite:tracking'`).
  - `src/lib/trackingToken.ts`: `signTrackingToken(orderId)`, `verifyTrackingToken(token)`, `buildTrackingUrl(orderId)`, `getTrackingBaseUrl()`.
  - `src/lib/whatsapp.ts`: `normalizePhoneNumber`, `buildWhatsAppOrderParameters`, `sendWhatsAppTemplate` (Graph v23.0 client, 8s timeout, retry classification).
  - `src/lib/whatsappOutbox.ts`: `runWhatsAppOutbox(limit)` (config check, claim via RPC, eligibility/opt-out/cancel/stale re-checks, backoff schedule, finish via RPC).
  - `src/app/api/cron/whatsapp-outbox/route.ts`: Authenticated cron route with `checkCronAuth` & `recordCronHeartbeat`.
  - `src/app/actions/orderActions.ts`: `after()` post-response kicks for COD and online paid orders.
  - `vercel.json` & `scripts/verify-scheduler.mjs`: Added `/api/cron/whatsapp-outbox` at `0 4 * * *`. Scheduler verified passing (`node scripts/verify-scheduler.mjs`).
  - `.env.example`: Added Phase 3 environment variables.
  - Unit tests: `src/tests/unit/lib/money.test.ts`, `src/tests/unit/lib/whatsapp.test.ts`, `src/tests/unit/lib/whatsappOutbox.test.ts`, `src/tests/unit/api/whatsappOutboxRoute.test.ts` (39/39 passed).
  - VC-2.2 mutation proof recorded in `EVIDENCE.md`.
- **T3.4 (Tracking Token, Route, and Link Viewer):** COMMITTED (`3b8d5e6`, `95da1d5`).
  - `src/app/t/[token]/route.ts`: GET handler verifies token and 307-redirects to `/track/order/{id}?t={token}` with `Cache-Control: no-store`; invalid -> 410.
  - `src/app/actions/trackActions.ts`: `getOrderTrackingData` accepts `trackingToken?`, authorizes session OR token, returns `viewer: 'session' | 'link'`. Added `getTrackingLink(orderId)` session-only action with resilient host/proto fallback.
  - `src/app/track/order/[id]/page.tsx`: Reads `?t=` on mount, passes to `getOrderTrackingData`, disables cancel, rating, and help when `viewer === 'link'`.
  - `src/app/checkout/success/SuccessContent.tsx`: Added "Copy tracking link" button backed by `getTrackingLink(orderId)` with safe clipboard handling.
  - Unit tests: `src/tests/unit/lib/trackingToken.test.ts`, `src/tests/unit/actions/trackToken.test.ts`, `src/tests/unit/app/trackRoute.test.ts` (18/18 passed).
  - VC-2.3 mutation proof recorded in `EVIDENCE.md`.
- **T3.5 (Cross-Device E2E & Operations Doc):** COMMITTED (`bb67cd2`, `a20e218`).
  - `src/tests/e2e/tracking-link.spec.ts`: Places consenting COD order, copies tracking link from success page, opens in a fresh cookie-less browser context, verifies tracker loads without cancel/help/rating controls, verifies no session cookie set, and asserts invalid token returns 410.
  - E2E runs: Passed twice consecutively (`1 passed (1.1m)` and `1 passed (35.6s)`).
  - `docs/WHATSAPP-SETUP.md`: Full Meta Cloud API, template body, variable sample values, env vars, cron scheduling, and dark launch manual. Clarifies incoming webhooks are not needed.
  - `docs/DEPLOY-CHECKLIST.md`: Updated with Phase 3 WhatsApp & cross-device tracking checklist.
- **Verification Evidence Log:** COMMITTED (`49af228`).
  - `docs/plans/2026-11-27-backlog-2-4-EVIDENCE.md` fully populated with passing outputs and mutation proofs for VC-2.1, VC-2.2, and VC-2.3.

---

## 2. Verification Summary

| Gate | Status | Command |
|------|--------|---------|
| Static Gates | PASS | `npm run verify:static` |
| Scheduler | PASS | `node scripts/verify-scheduler.mjs` |
| Lint | PASS (0 errors) | `npm run lint` |
| Production Build | PASS | `npm run build` |
| DB Integration | PASS (10/10) | `npm run test:integration -- src/tests/integration/whatsapp/outbox.test.ts` |
| Phase 3 Unit Tests | PASS (66/66) | `npx vitest run src/tests/unit/lib/money.test.ts src/tests/unit/lib/whatsapp.test.ts src/tests/unit/lib/whatsappOutbox.test.ts src/tests/unit/api/whatsappOutboxRoute.test.ts src/tests/unit/lib/trackingToken.test.ts src/tests/unit/actions/trackToken.test.ts src/tests/unit/app/trackRoute.test.ts src/tests/unit/actions/orderActions.consent.test.ts src/tests/unit/components/checkoutConsent.test.tsx` |
| Cross-Device E2E | PASS (2 consecutive) | `npx playwright test --project=e2e-src --no-deps src/tests/e2e/tracking-link.spec.ts --workers=1` |

---

## 3. Operations & Dark Shipping

- `WHATSAPP_ENABLED=false` is default across all environments.
- Enabling in production requires:
  1. Registering the Utility template on Meta Business Manager with the 5 positional parameters (sample values documented in `docs/WHATSAPP-SETUP.md`).
  2. Obtaining a permanent System User access token.
  3. Setting `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_TEMPLATE_NAME`, `WHATSAPP_TEMPLATE_LANG`, `NEXT_PUBLIC_RESTO_APP_URL`, and `WHATSAPP_ENABLED=true`.

---

## 4. Suggested Skills for Next Agent

- `verification-before-completion`: Ensure all claims have concrete test outputs before closing tasks.
- `clean-code`: Maintain concise, strictly-typed patterns without unnecessary boilerplate.
- `testing-patterns`: Guidelines for unit, integration, and E2E testing with deterministic assertions.
