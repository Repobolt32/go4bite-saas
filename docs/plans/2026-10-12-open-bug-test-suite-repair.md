# Open-Bug Test Suite Repair — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the 6 pre-existing unit-test failures (`task2-auth-razorpay-guard` ×2, `task6-serviceability` ×2, `open-bugs-t006-t019` ×2) pass by fixing stale test fixtures/mocks — without changing product code.

**Architecture:** All six failures are test-harness defects (mock drift / missing cache reset / missing collaborator mock). The production behavior in `orderActions.createOrder`, `authActions.login`, and `tripRouteCache` is already correct and is confirmed by inspection. Each task repairs one spec's fixtures and proves red→green. Guard: no `src/lib/razorpay.ts` or `src/app/actions/authActions.ts` edits — AGENTS.md requires approval for those, and none are needed.

**Tech Stack:** Vitest 4, TypeScript strict, Next.js server actions, Supabase JS mock chains.

**Spec:** `KNOWN-BUGS.md` §"Verification" (the 6 failures), plus root-cause analysis in this plan's per-task "Root Cause" blocks.

## Global Constraints

- No product-code changes. Every edit is confined to `src/tests/**`.
- Do not touch `src/lib/razorpay.ts` or `src/app/actions/authActions.ts` (AGENTS.md: approval required).
- Follow existing test patterns (hoisted mocks, `vi.mock`, reset in `beforeEach`).
- Tier-1 verification per task: `npm run lint` + `npx vitest run <touched file>`.
- Final Tier-2 verification: `npx vitest run` (full unit suite) must show `0 failed`.

## Verification Criteria (Acceptance)

**A goal is complete only when every criterion below has pasted command evidence.** All commands run from the repo root (`E:\desktop\go4bite\go4bite-code`). "Expected" is the literal substring to find in the output.

### Per-task (red → green)

| ID | Command | Expected | Failure means |
|----|---------|----------|---------------|
| VC-A0 | `npx vitest run src/tests/unit/actions/open-bugs-t006-t019.test.ts` **before** Task A edits | `2 failed` and `Internal Server Error` present | Red not reproduced — investigate before fixing |
| VC-A1 | `npx vitest run src/tests/unit/actions/open-bugs-t006-t019.test.ts` **after** Task A | `Tests  7 passed (7)` and `Test Files  1 passed` | Mock branch wrong; re-check `app_settings` chain shape |
| VC-B0 | `npx vitest run src/tests/unit/actions/task6-serviceability.test.ts` **before** Task B edits | `2 failed` and `outside our service area` present | Red not reproduced — investigate before fixing |
| VC-B1 | `npx vitest run src/tests/unit/actions/task6-serviceability.test.ts` **after** Task B | `Tests  5 passed (5)` and `Test Files  1 passed` | Cache not cleared or cleared too late |
| VC-C0 | `npx vitest run src/tests/unit/actions/task2-auth-razorpay-guard.test.ts` **before** Task C edits | `2 failed` | Red not reproduced — investigate before fixing |
| VC-C1 | `npx vitest run src/tests/unit/actions/task2-auth-razorpay-guard.test.ts` **after** Task C | `Tests  5 passed (5)` and `Test Files  1 passed` | `supabaseAdmin`/`checkLicense` stub incomplete |

### Suite-level (Tier 2 gate — after all tasks)

| ID | Command | Expected | Failure means |
|----|---------|----------|---------------|
| VC-D1 | `npx vitest run` | `Test Files  0 failed` **and** `Tests  0 failed` (target: `1968 passed | 12 skipped`) | A regression or an incomplete fix exists |
| VC-D2 | `npm run lint` | exit code 0 (no `error`) | Lint/type error introduced |
| VC-D3 | `npm run build` | exit code 0 and `✓ Compiled successfully` | Build broken |
| VC-D4 | `git diff --name-only HEAD` (working tree) | **only** paths under `src/tests/` (plus optionally `docs/` / `KNOWN-BUGS.md`) | A product file was changed — violates the no-product-code constraint |
| VC-D5 | `git diff --name-only HEAD -- src/lib/razorpay.ts src/app/actions/authActions.ts` | **empty** | Off-limits files touched — revert before proceeding |

### Explicit non-goals (must NOT be required to pass)

- The 12 skipped tests may stay skipped.
- `KNOWN-BUGS.md` "leftovers" cleanup is optional (Task D Step 3) and not a completion gate.
- No E2E (`npx playwright test`) run required at this tier.

### Definition of Done

All of VC-A1, VC-B1, VC-C1, VC-D1, VC-D2, VC-D3 pass; VC-D4 and VC-D5 confirm a test-only diff; and each of VC-A0/VC-B0/VC-C0 was observed as red before its fix (TDD red→green evidence, not just final green).

## File Structure

| File | Change | Responsibility |
|------|--------|----------------|
| `src/tests/unit/actions/open-bugs-t006-t019.test.ts` | Modify T-011 + T-012 mock impls | Add missing `app_settings` branch so `createOrder`'s 4-way `Promise.all` resolves |
| `src/tests/unit/actions/task6-serviceability.test.ts` | Modify `beforeEach` + imports | Clear the module-level leg cache between tests so distances don't leak |
| `src/tests/unit/actions/task2-auth-razorpay-guard.test.ts` | Add `vi.mock` blocks | Stub `supabaseAdmin` (no `owner_credentials` row) + `checkLicense` so the env-password path is deterministic |

---

## Task A: Fix `open-bugs-t006-t019` T-011 + T-012 (missing `app_settings` mock)

**Files:**
- Modify: `src/tests/unit/actions/open-bugs-t006-t019.test.ts:259` (T-011 `return {}`) and `:334` (T-012 `return {}`)

**Root Cause:** Commit `0c63242` parallelized `createOrder`'s reads into a 4-way `Promise.all` (`src/app/actions/orderActions.ts:160-165`) that now includes `supabaseAdmin.from('app_settings').select('delivery_enabled, max_delivery_radius').eq('id','global').single()`. The T-011 and T-012 mock implementations only branch on `menu_items`, `offers`, and `restaurant_settings`, then `return {}` — so `app_settings` yields `{}` and `.select` is `undefined`. The thrown `TypeError` is swallowed by the outer `try/catch` → `'Internal Server Error'`, which is what both assertions see.

**Interfaces:**
- Consumes: the real `createOrder` app_settings read shape (`.select(...).eq(...).single()` → `{ data: { delivery_enabled, max_delivery_radius } }`).
- Produces: n/a (test only).

- [x] **Step 1: Reproduce red**

Run: `npx vitest run src/tests/unit/actions/open-bugs-t006-t019.test.ts`
Expected: FAIL — 2 failed; errors show `expected 'Internal Server Error' to contain 'Minimum order amount is ₹199'` and `...to contain 'Restaurant is currently closed'`.

- [x] **Step 2: Add the `app_settings` branch to the T-011 mock**

In `src/tests/unit/actions/open-bugs-t006-t019.test.ts`, inside the T-011 `mocks.mockFrom.mockImplementation` (the block starting `it('rejects order when subtotal is below restaurant min_order_amount'`), insert this branch immediately before the final `return {};` (line 259):

```ts
        if (table === 'app_settings') {
          return {
            select: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                single: vi.fn().mockResolvedValue({
                  data: { delivery_enabled: true, max_delivery_radius: null },
                  error: null,
                }),
              }),
            }),
          };
        }
```

- [x] **Step 3: Add the `app_settings` branch to the T-012 mock**

In the T-012 `it('rejects createOrder when outside operating hours')` mock implementation, insert the identical `app_settings` branch immediately before the final `return {};` (line 334). Same block as Step 2.

- [x] **Step 4: Verify green (targeted)**

Run: `npx vitest run src/tests/unit/actions/open-bugs-t006-t019.test.ts`
Expected: PASS — 7 passed.

- [x] **Step 5: Run lint (Tier 1)**

Run: `npm run lint`
Expected: 0 errors.

- [x] **Step 6: Commit**

```bash
git add src/tests/unit/actions/open-bugs-t006-t019.test.ts
git commit -m "test(orders): mock app_settings in min-order/hours specs (BUG-062 read drift)"
```

---

## Task B: Fix `task6-serviceability` (stale module-level leg cache)

**Files:**
- Modify: `src/tests/unit/actions/task6-serviceability.test.ts:1-2` (imports), and `beforeEach` at `:117-171`

**Root Cause:** `createOrder` routes through `fetchLegRouteCached` (`src/lib/tripRouteCache.ts:66`) using a rounded-coords `legKey` (`orderActions.ts:250`). The two "unknown distance" and "within radius" tests use the **same** `validInput.lat/lng` as the earlier "exceeds radius" test (24.79/85.01), so they produce the same `legKey`. The module-level `legCache` is never cleared between tests, so the 15 km entry written by the "exceeds radius" test is served to the later tests. The `getGoogleMapsRouteData` mock for those tests (null / 3 km) is ignored; distance stays 15 km → `15 > radius` → `'Delivery address is outside our service area.'` and `success: false`.

> Note: `fetchLegRouteCached` **does** check expiry (`tripRouteCache.ts:72`); the KNOWN-BUGS "leftovers" entry claiming otherwise is stale. The defect is test isolation, not product caching.

**Interfaces:**
- Consumes: `clearTripRouteCaches()` from `@/lib/tripRouteCache` (already exported, `tripRouteCache.ts:61`).
- Produces: n/a (test only).

- [x] **Step 1: Reproduce red**

Run: `npx vitest run src/tests/unit/actions/task6-serviceability.test.ts`
Expected: FAIL — 2 failed: `expected 'Delivery address is outside our service area.' to be 'Unable to calculate delivery route. Please try again.'` and `expected false to be true`.

- [x] **Step 2: Import the cache reset**

At the top of `src/tests/unit/actions/task6-serviceability.test.ts`, immediately after line 2 (`import type { OrderInput } ...`), add:

```ts
import { clearTripRouteCaches } from '@/lib/tripRouteCache';
```

- [x] **Step 3: Clear the cache in `beforeEach`**

Inside the `describe('Task 6: Enforce serviceability server-side', ...)` `beforeEach` block, add as the first statement (before `currentTable = '';` at line 118):

```ts
    clearTripRouteCaches();
```

- [x] **Step 4: Verify green (targeted)**

Run: `npx vitest run src/tests/unit/actions/task6-serviceability.test.ts`
Expected: PASS — 5 passed.

- [x] **Step 5: Run lint (Tier 1)**

Run: `npm run lint`
Expected: 0 errors.

- [x] **Step 6: Commit**

```bash
git add src/tests/unit/actions/task6-serviceability.test.ts
git commit -m "test(serviceability): clear leg cache between cases — stop distance leak"
```

---

## Task C: Fix `task2-auth-razorpay-guard` (real DB reachable; env-path not deterministic)

**Files:**
- Modify: `src/tests/unit/actions/task2-auth-razorpay-guard.test.ts` (add mocks near lines 5-31)

**Root Cause:** `authActions.login` → `verifyOwnerPassword` (`authActions.ts:45`) first calls `getOwnerPasswordHash()`, which queries `supabaseAdmin.from('owner_credentials')...maybeSingle()` (`authActions.ts:55-68`). The test file never mocks `@/lib/supabaseAdmin`, so the **real** client runs; when a persisted `owner_credentials` row exists its bcrypt hash takes precedence over `ADMIN_PASSWORD` by design. That makes:
- Test 1 (ADMIN_PASSWORD unset, probe password): hash exists → `bcrypt.compare` false → `'Invalid password'` instead of the expected `'Server configuration error'`.
- Test 3 (env password set, correct password): hash still wins → `false` instead of `true`.

`login` also calls `checkLicense()` (`authActions.ts:98`); unconfigured/unreachable licenses resolve to `unconfigured`/`fail_open` (never `locked`), so it does not block — but it must be pinned for a deterministic test.

> The product behavior is correct and intentional ("persisted hash retires the env password"). The spec must stub the collaborator so it exercises the env-password path it claims to test. No `authActions.ts` change.

**Interfaces:**
- Consumes: `supabaseAdmin.from('owner_credentials').select('password_hash').eq('id','owner').maybeSingle()` → `{ data: null, error: null }`; `checkLicense()` → `{ state: 'active' }`.
- Produces: n/a (test only).

- [x] **Step 1: Reproduce red**

Run: `npx vitest run src/tests/unit/actions/task2-auth-razorpay-guard.test.ts`
Expected: FAIL — 2 failed: `expected 'Invalid password' to be 'Server configuration error'` and `expected false to be true`.

- [x] **Step 2: Add the `supabaseAdmin` mock**

In `src/tests/unit/actions/task2-auth-razorpay-guard.test.ts`, after the `vi.mock('next/headers', ...)` block (after line 31), add:

```ts
vi.mock('@/lib/supabaseAdmin', () => {
  const chain = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
  };
  return { supabaseAdmin: { from: vi.fn(() => chain) } };
});
```

- [x] **Step 3: Pin the license check**

Immediately after the block from Step 2, add:

```ts
vi.mock('@/lib/license', () => ({
  checkLicense: vi.fn().mockResolvedValue({ state: 'active' }),
}));
```

- [x] **Step 4: Verify green (targeted)**

Run: `npx vitest run src/tests/unit/actions/task2-auth-razorpay-guard.test.ts`
Expected: PASS — 5 passed.

- [x] **Step 5: Run lint (Tier 1)**

Run: `npm run lint`
Expected: 0 errors.

- [x] **Step 6: Commit**

```bash
git add src/tests/unit/actions/task2-auth-razorpay-guard.test.ts
git commit -m "test(auth): stub owner_credentials + license — pin env-password path"
```

---

## Task D: Full-suite gate (Tier 2)

**Files:** none.

- [x] **Step 1: Run the full unit suite**

Run: `npx vitest run`
Expected: `Test Files 0 failed`, `Tests 0 failed` (the previous 1962 passed / 6 failed → now 1968 passed / 0 failed; 12 skipped unchanged).

- [x] **Step 2: Run the build**

Run: `npm run build`
Expected: ✓ compiled, all static pages generated.

- [x] **Step 3 (optional, if a milestone/PR is imminent): update `KNOWN-BUGS.md`**

Change the §Verification line to record `1968 passed / 0 failed / 12 skipped` and mark the three suites fixed; correct the stale "leftovers" bullet (leftover #3 is inaccurate — `fetchLegRouteCached` does check expiry). Commit separately as `docs:`.

---

## Self-Review

- **Spec coverage:** All 6 documented failures map to Tasks A (2), B (2), C (2). ✓
- **Placeholder scan:** No TBD/TODO; every step has exact code/lines. ✓
- **Type consistency:** `clearTripRouteCaches` (exported, `tripRouteCache.ts:61`) and the mock chain shapes match the call sites in `orderActions.ts:160-165` and `authActions.ts:57-61`. ✓
- **Constraint check:** No product-file edits; auth/razorpay untouched. ✓

## Known Limitations

- Test-only repairs: they lock in the *current* product contract. If `createOrder` later drops the `app_settings` read, Task A's mocks become dead code — acceptable (the tests assert observable outcomes, not the read itself).
- `task6` depends on the rounded-coords `legKey`; the fix clears the cache but does not make coords unique per test. Clearing is the correct, minimal isolation fix.
