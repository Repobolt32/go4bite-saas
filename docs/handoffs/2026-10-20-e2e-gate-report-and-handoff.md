# Full Pre-Deploy Gate — Failure Report and Handoff

Date: 2026-10-20
Branch: `feat/billing-followups` (HEAD `2217787`, not `main`)
Working tree: uncommitted (61 changed files from the P1–P20 batch + this session's E2E fixes)
Gate command: `npm run verify:predeploy`
Outcome: **FAILED** (exit 1)

This document is both the incident report and the next-session handoff. Every claim
below is tied to the command output, a file line, or a live probe. Items marked
**UNVERIFIED** were not reproduced in isolation yet.

---

## 1. Executive summary

| Gate | Result |
|---|---|
| `npm run lint` | PASS — 0 errors, 8 pre-existing warnings |
| `npm run test` (Vitest) | PASS — 2557 passed, 13 skipped (301 files) |
| `npm run build` | PASS — exit 0; one non-blocking Turbopack warning at `src/lib/gcpVertex.ts:40` |
| `npx playwright test` | **FAIL — 56 passed, 19 failed, 12 did not run (21.4 min)** |

The 19 E2E failures are **not failures of the six specs fixed this session**
(`cod-happy-path`, `cod-cancel-window`, `discount-offer`, `failure-path-sweep`,
`offer-scenarios`, `order-lifecycle-hardening`). Those passed in the serial/e2e
projects. The failures are concentrated in:

1. **Owner login is blocked by a persisted credential mismatch** (4 tests).
2. **Online-payment UI is absent because Razorpay keys are not configured** (4 tests).
3. **Legacy E2E fixtures still mint pre-hardening JWT/customer sessions, and seed GPS
   jumps that the new velocity guard rejects** (6 tests).
4. **Missing external test infrastructure** — a hardcoded `localhost:3010` rider
   simulator (1 test), and a live menu with fewer than 3 items (1 test).
5. **Three unclassified failures** that need one targeted rerun each
   (`failure-path-sweep-14`, `search-offline-fixes` Bug 2, `batch-posthoc-merge` case 1
   continuation).

The gate cannot be green in this environment without decisions on credentials and
external services. Do not weaken assertions or bypass auth to force it green.

---

## 2. Exact failure list

| # | Project | Spec / test | Group |
|---|---|---|---|
| 1 | e2e-src | `admin-plan-page.spec.ts:13` — owner sees plan/usage/statement after real login | A |
| 2 | e2e-src | `login-during-grace.spec.ts:17` — expired-within-grace login | A |
| 3 | e2e-src | `owner-rider-smoke.spec.ts:53` — admin login + owner dashboard | A |
| 4 | e2e-src | `owner-rider-smoke.spec.ts:64` — cancelled-orders surface | A |
| 5 | e2e-src | `razorpay-csp.spec.ts:93` — Pay button unlocks once ready | B |
| 6 | e2e-src | `razorpay-csp.spec.ts:118` — payment modal opens | B |
| 7 | e2e-src | `state-ux-repros.spec.ts:145` — dismiss + retry reuses one order row | B |
| 8 | e2e-src | `state-ux-repros.spec.ts:176` — background mid-payment no stuck overlay | B |
| 9 | e2e-src | `w2-w5-manual-verification.spec.ts:236` — W2 home banner | C |
| 10 | chromium | `tests/cod-revenue-cost-vc.spec.ts:106` — VC-T1 tracker map | C |
| 11 | chromium | `tests/tracker-staleness-vc.spec.ts:75` — VC2 clock drift | C |
| 12 | chromium | `tests/tracker-staleness-vc.spec.ts:101` — VC4 writer death | C |
| 13 | chromium | `tests/tracker-staleness-vc.spec.ts:165` — VC6 bounded poll | C |
| 14 | chromium | `tests/live-rider-movement.spec.ts:74` — rider movement | C |
| 15 | e2e-src | `batch-posthoc-merge.spec.ts:354` — grouped trip card | D |
| 16 | e2e-src | `failure-path-sweep-14.spec.ts:53` — keyless distance service | D |
| 17 | e2e-src | `search-offline-fixes.spec.ts:186` — offline rider chip | D |
| 18 | chromium | `tests/capacitor-cart.spec.ts:182` — cart integrity | E |
| 19 | chromium | `tests/rider-trip-sim.spec.ts:55` — measured Google calls | E |

Groups: A = owner credential; B = missing Razorpay; C = stale auth/GPS fixtures;
D = needs targeted diagnosis; E = external infrastructure/live data.

The 12 "did not run" tests are downstream of serial-describe aborts; rerun after the
first failure in each serial file is fixed.

---

## 3. Root-cause detail

### A. Persisted owner password does not match `.env` (4 failures)

Evidence:

```
owner_credentials row present: true
bcrypt.compare(process.env.ADMIN_PASSWORD, row.password_hash): false
```

`src/app/actions/authActions.ts:44-52` (`verifyOwnerPassword`) intentionally prefers the
persisted `owner_credentials.password_hash` over env `ADMIN_PASSWORD`; that is the
post-changePassword rotation behavior from P15, not a bug. The live/E2E DB therefore has
an owner password that is not the one the specs type. Screenshots show
`Invalid password` with the `.env` value.

Do **not** change the precedence back to env. Correct options:

- Reset the `owner_credentials` row to a known test hash with explicit owner approval
  (a data change, not a code change), or
- Use the actual persisted password via a test-only secret, or
- Point E2E at a throwaway project whose owner password is provisioned by the harness.

Recommended: throwaway Supabase project + a provisioning step that sets the same
`ADMIN_PASSWORD` used by Playwright. This also satisfies `todo.md`'s "never probe a live
deployment" rule.

### B. Online payment is disabled because Razorpay keys are absent (4 failures)

`src/components/CheckoutForm.tsx:27-28` defines `RAZORPAY_KEY_ID` from
`NEXT_PUBLIC_RAZORPAY_KEY_ID`; the Pay submit button at `CheckoutForm.tsx:1212` renders
only when `paymentCfg.enabled` is true. `.env`, `.env.local`, and `.env.e2e` contain no
`RAZORPAY_*` keys. The page snapshot for the failing tests shows **only**
`button "Cash on Delivery"`; `button[type="submit"]` does not exist. The Razorpay CSP
specs also assert the SDK/popup flow, so they cannot be converted to COD without losing
their purpose.

Required configuration (in `.env.e2e` or the Playwright webServer env, never committed):

- `NEXT_PUBLIC_RAZORPAY_KEY_ID=rzp_test_...`
- `RAZORPAY_KEY_ID=rzp_test_...`
- `RAZORPAY_KEY_SECRET=...`
- `RAZORPAY_WEBHOOK_SECRET=...` (only for webhook specs)

The server log from the same run confirms the missing key:
`PaymentTenantError: RAZORPAY_KEY_ID is not configured`.

If test keys are not available, mark these specs `test.skip` with an explicit
`requires RAZORPAY_* test keys` reason and exclude them from the gate — but then the
gate no longer covers the checkout/payment path and must be reported as partial.

### C. Legacy fixtures predate the P1–P20 session hardening (6 failures)

These are expected consequences of intentional fixes; the fixtures need to model the
new contracts, not the product code being reverted.

**C1 — tracking pages require a signed customer session (P2).**
`src/app/actions/trackActions.ts:236-239` now returns `not_found` unless
`verifyCustomerSession()` succeeds and the session's signed `orderIds` contains the
order. `src/lib/auth.ts:250` (`verifyRoleToken`) requires the role-scoped issuer/audience.
`tests/live-rider-movement.spec.ts` and `tests/tracker-staleness-vc.spec.ts` navigate to
`/track/order/<id>` with no customer cookie, so the map controls never render.

`src/tests/e2e/w2-w5-manual-verification.spec.ts` mints
`new SignJWT({ phone, orderIds }).sign(JWT_SECRET)` — no `role`, `iss`, `aud`, or
`phone_verified`. That token is rejected after P2.2/P2.5; the home banner never appears.

Fix: use `signCustomerSession(phone, orderIds, phoneVerified)` from `src/lib/auth.ts` and
set the resulting `customer_session` cookie in the Playwright context before navigation.
Do not add an unauthenticated tracking bypass.

**C2 — GPS velocity guard rejects the fixtures' instant jumps (P5.3).**
`src/lib/riderLocationWrite.ts:15` caps rider speed at 120 km/h and rejects a move of
>50 m with zero elapsed time. `tests/tracker-staleness-vc.spec.ts` seeds
`current_location` and `location_updated_at` at insert time, then immediately posts a
~77 m move; `tests/live-rider-movement.spec.ts` posts a same-point fix and then a ~140 m
move in immediate succession. The writer returns 400 (`postRes.ok()` false), so the
subsequent map assertions time out.

Fix the fixtures, not the guard: seed `location_updated_at` a few minutes in the past and
insert a realistic delay (or smaller steps) between moves; each accepted move must stay
under 120 km/h by construction. Add a comment explaining the invariant.

**C3 — raw rider/admin tokens in `tests/cod-revenue-cost-vc.spec.ts`.**
`signRiderToken()` at lines 35-41 signs `{ id, name, phone }` with the raw `JWT_SECRET`;
`signAdminToken()` signs `{ role: 'admin' }` without `iss`/`aud`. After P2.2/P15 these are
not valid role-scoped sessions. The file fails at the first test (VC-T1), so the rest of
the serial file does not run. Replace with `signRiderSession` / `signAdminSession` from
`src/lib/auth.ts` and carry the current token epoch.

### D. Unclassified — needs one targeted rerun each (3 failures)

These are **not** assigned a root cause yet. Reproduce individually with `--workers=1`
and a trace before changing code.

1. `src/tests/e2e/failure-path-sweep-14.spec.ts:53` — after adding an item, the test
   clicks `a[href="/checkout"]` and waits for `/checkout`; navigation never happens
   (15 s). The snapshot still shows the home page with quantity 1. Likely a stale cart
   UI selector or a hydration/click race; **UNVERIFIED**.
2. `src/tests/e2e/search-offline-fixes.spec.ts:186` — the card is found, but
   `button:has-text("Out for Delivery")` is absent. Check the seeded order status; the
   button label may differ once the order is already `out_for_delivery`; **UNVERIFIED**.
3. `src/tests/e2e/batch-posthoc-merge.spec.ts:354` — rider logs in, but the grouped-trip
   card with the expected text/button never appears. Check whether the rider card is an
   offer card (customer name intentionally stripped by P4.3) or a post-accept trip card;
   **UNVERIFIED**.

Do not "fix" these by adding arbitrary waits. Capture the DOM snapshot and the server
action return value first.

### E. External infrastructure / live data (2 failures)

1. `tests/rider-trip-sim.spec.ts:25` targets `http://localhost:3010` and reads
   `FETCH_TAP_LOG`. `playwright.config.ts` starts only 3000, 3001, and 3002. This is a
   manual instrumented test, not part of the standard webServer set. Either add a
   dedicated project/server or skip it with an explicit precondition such as
   `RIDER_TRIP_SIM_URL` being set.
2. `tests/capacitor-cart.spec.ts:182` asserts the live menu has at least 3 items.
   `ensureE2EMenu()` (`src/tests/e2e/e2eMenuSeed.ts:93-106`) seeds only when **zero**
   items are available; this DB has one or two, so no seed runs. Seed when count < 3 or
   use a dedicated throwaway project. Do not make the test accept 2 items.

---

## 4. What is already proven green

- Tier 3 gates: lint, full Vitest suite, and production build all pass (see summary).
- The six specs touched this session pass in their correct projects:
  - `e2e-serial-global`: `discount-offer`, `failure-path-sweep`, `offer-scenarios`.
  - `e2e-src`: `cod-happy-path`, `cod-cancel-window`, `order-lifecycle-hardening`.
- Targeted unit tests for the `OrderBroadcast` data-attribute change:
  3 files, 72 passed / 9 skipped.
- The earlier "No tests found" for the three serial specs was a project-routing mistake,
  not a product failure: `e2e-src` deliberately `testIgnore`s them and
  `e2e-serial-global` owns them (`playwright.config.ts:61-90`).

---

## 5. Methodology: TDD, SDD, or what?

Use **both, for different layers**:

1. **Spec first (lightweight, not a full SDD program).** This gate depends on external
   state: credentials, Razorpay keys, a rider simulator, and a live database. Write a
   one-page **E2E Environment Contract** that lists required vars/services and the
   supported run target (throwaway project, never live). Add a preflight check that
   fails with an actionable message before Playwright starts. This is the part SDD is
   good for: define the environment and acceptance boundary before fixing tests.
2. **Fixture-first TDD for every failing spec.** One red failure → one fixture/config
   change → rerun that spec green → next. Do not batch all 19. The red test is the
   failing Playwright spec; the green is the same spec passing with the new contract.
3. **Systematic debugging for group D.** Do not guess. Read the trace, capture the DOM
   and server action result, then form one hypothesis.
4. **No new product VCs for test drift.** VCs are business-outcome checks that must be
   RED on the pre-fix product and GREEN after. A stale fixture that fails because it
   never mints a valid session is not a product VC. Reclassify it as test infrastructure.
5. **Do write VCs for the gate and for the product contracts already changed.**
   Existing P2/P5.3/P15 VCs in `todo.md` already cover the behavior. Add only:
   - **VC-GATE-1**: on a clean, documented E2E environment, `npm run verify:predeploy`
     exits 0 with nonzero E2E counts (no "No tests found", no silent skips).
   - **VC-GATE-2**: without Razorpay test keys, the gate fails fast with a clear
     "payments not configured" precondition message (or runs a declared partial scope).
   - **VC-GATE-3**: an unauthenticated `/track/order/<id>` returns no PII and no map;
     a session minted by `signCustomerSession` for that order renders the tracker.
   - **VC-GATE-4**: a rider GPS write >120 km/h (or >50 m with zero elapsed) is rejected;
     a legitimate timed move is accepted. (This is already VC-5.3; reference it rather
     than duplicating it.)
   - **VC-GATE-5**: owner login with the provisioned test password reaches
     `/admin/orders`; the DB `owner_credentials` hash and the test secret are the same
     by construction.

   These are acceptance checks for the harness, not new security findings. Keep them in
   the handoff/plan, not in `batch_todo.md`.

Recommended sequence:

```
0. Decide the environment contract + credentials (blocker).
1. Fix groups A and B (configuration, not code).
2. Fix C (session/GPS fixtures) one spec at a time.
3. Diagnose D with individual traces.
4. Make E explicit (dedicated server or declared skip).
5. Run each project, then the full gate.
6. Update todo.md evidence log with exact counts and any declared partial scope.
7. Commit only after the gate is green (or the user accepts a documented partial gate).
```

---

## 6. Handoff runbook

### 6.1 Preflight (do this first)

```bash
git status --short
git log -1 --oneline
ss -ltnp | grep -E ':300[0-2]|:3010' || true
```

Decisions required from the owner:

- [ ] Use a throwaway Supabase project for E2E, or confirm the current project may be
      mutated.
- [ ] Provide/rotate the test owner password and align `owner_credentials` (or provision
      it in the throwaway project).
- [ ] Provide Razorpay **test** keys, or approve a declared partial gate that excludes
      online-payment specs.
- [ ] Decide whether `tests/rider-trip-sim.spec.ts` gets a dedicated 3010 server or an
      explicit environment-gated skip.

### 6.2 Reproduce one group at a time

```bash
# Group A — owner login
npx playwright test src/tests/e2e/owner-rider-smoke.spec.ts \
  src/tests/e2e/admin-plan-page.spec.ts src/tests/e2e/login-during-grace.spec.ts \
  --project=e2e-src --no-deps --workers=1

# Group B — online payment (requires keys)
npx playwright test src/tests/e2e/razorpay-csp.spec.ts \
  src/tests/e2e/state-ux-repros.spec.ts \
  --project=e2e-src --no-deps --workers=1

# Group C — tracking/session/GPS fixtures
npx playwright test src/tests/e2e/w2-w5-manual-verification.spec.ts \
  --project=e2e-src --no-deps --workers=1
npx playwright test tests/live-rider-movement.spec.ts \
  tests/tracker-staleness-vc.spec.ts tests/cod-revenue-cost-vc.spec.ts \
  --project=chromium --no-deps --workers=1

# Group D — one at a time, with trace
npx playwright test src/tests/e2e/failure-path-sweep-14.spec.ts \
  --project=e2e-src --no-deps --workers=1 --trace=on
npx playwright test src/tests/e2e/search-offline-fixes.spec.ts \
  --project=e2e-src --no-deps --workers=1 --trace=on
npx playwright test src/tests/e2e/batch-posthoc-merge.spec.ts \
  --project=e2e-src --no-deps --workers=1 --trace=on
```

### 6.3 Fixture repair notes

- **Customer session:** `signCustomerSession(phone, orderIds, phoneVerified)` from
  `src/lib/auth.ts:270`; cookie name `customer_session`; set via
  `context.addCookies([{ name: 'customer_session', value: token, url: baseURL }])`.
- **Rider session:** `signRiderSession({ id, name, phone })` from `src/lib/auth.ts`;
  the COD specs already do this at `cod-happy-path.spec.ts:34`.
- **Admin session:** `signAdminSession()` from `src/lib/auth.ts:82`; it reads the
  current `admin_session_state.token_version`. Raw `{ role: 'admin' }` tokens are no
  longer sufficient.
- **Velocity fixtures:** seed `riders.location_updated_at` to e.g. `now - 5 minutes`,
  then either wait between moves or use steps small enough that the implied speed is
  under 120 km/h. Keep the test's intent (a visible move), not the exact old coordinates.
- **Rider offer cards:** P4.3 intentionally strips `customer_name` from
  `getOffersForRider` (`src/app/actions/riderActions.server.ts:1199`). Assert on
  `data-order-id`/`data-testid` (already added to `OrderBroadcast.tsx`) or on
  `friendly_id`, never on the customer name.

### 6.4 Gate acceptance

```bash
npm run lint
npm run test
npm run build
npx playwright test --workers=1   # full, no project filter
```

Pass criteria:

- lint 0 errors (warnings allowed if unchanged);
- Vitest 0 failed;
- build exit 0;
- Playwright 0 failed, 0 did not run unintentionally; any skip must print a reason and
  be listed in the report;
- no `No tests found` and no silent truncation (`test.only` already removed once in this
  repo's history).

Then update the Evidence Log in `todo.md` with the exact counts and the declared scope.
Do not mark goal checkboxes green if the gate was partial.

---

## 7. Current uncommitted state (do not lose)

This session's edits (on top of the inherited P1–P20 batch):

- `playwright.config.ts` — added `NEXT_PUBLIC_ENABLE_COD: 'true'` to the 3000/3001
  webServers.
- `src/components/rider/OrderBroadcast.tsx` — added `data-testid="broadcast-offer"` and
  `data-order-id`.
- `src/tests/e2e/cod-happy-path.spec.ts` — rider JWT role claim; non-proximity
  `GEO_NEAR`; broadcast ownership by `data-order-id`; stale-order cleanup.
- `src/tests/e2e/cod-cancel-window.spec.ts` — non-proximity `GEO_NEAR`.
- `src/tests/e2e/discount-offer.spec.ts` — `Sub Total` label; decimal-safe currency
  parsing.
- `src/tests/e2e/failure-path-sweep.spec.ts` — non-proximity `GEO_NEAR`.
- `src/tests/e2e/offer-scenarios.spec.ts` — `Sub Total`; assert the Discount line
  instead of a percentage.
- `src/tests/e2e/order-lifecycle-hardening.spec.ts` — rider JWT role claim.

The inherited batch includes the P1–P20 source/migration/test changes; nothing is
committed. Do not reset or stash without checking with the owner: this working tree is
the only copy of that work.

---

## 8. Explicit non-goals

- Do not relax `verifyAdminSession`, `verifyCustomerSession`, or the GPS velocity guard
  to make the tests pass.
- Do not re-enable anonymous tracking or restore `customer_name` to rider offers.
- Do not commit `.env`/test credentials.
- Do not run the gate against a live restaurant database; use a throwaway project.
- Do not claim the gate is green until the exact command has been rerun and the counts
  are recorded.
