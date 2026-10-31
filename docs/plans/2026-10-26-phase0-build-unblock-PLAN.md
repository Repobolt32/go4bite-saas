# Phase 0 — Build Unblock + Commit Hygiene Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal-session kickoff** — paste into `goal_set` when running this plan as a goal:

- **objective:** Execute `docs/plans/2026-10-26-phase0-build-unblock-PLAN.md` task-by-task in order — fix the 4 tsc errors, verify tier-1+2, land the normalization + 3 disjoint commits.
- **successCriteria:** Every row of "Goal-Session Verification Map" (bottom of this file) passes — `npx tsc --noEmit` exit 0, `npm run build` exit 0, targeted vitest + the cod-cancel E2E spec green, lint 0 errors, and `git diff HEAD~3 HEAD~2 --name-only` lists exactly the 4 auth/proxy files — with all task checkboxes ticked and commits landed.
- **constraints:** localhost + throwaway Supabase + Razorpay test keys only (never probe a live deployment); never stage `.env`/`.claude`; no `git add -A` (448-file CRLF noise — renormalize first); server actions keep `{ success, data?, error? }` shape; on any red gate, stop and report (goal_block) instead of claiming done.

**Goal:** Make `npm run build` green and land the uncommitted refund-UI + auth/proxy work as clean, separated commits without CRLF noise or secrets.

**Architecture:** Fix the 4 TypeScript errors in place (standardize on the `foodGst` interface field; narrow the `cancelOrder` union with `'data' in res`), verify with tier-1 + tier-2 commands, then normalize line endings once and stage three disjoint commits (auth/proxy, refund UI, docs/todo). No behavior changes in this phase.

**Tech Stack:**
- Next.js 16.3.8 (`next build` typechecks; Vitest does not) — https://github.com/vercel/next.js/blob/canary/docs/01-app/02-guides/migrating-to-cache-components.mdx
- TypeScript strict mode, discriminated-union narrowing (`'data' in res`)
- Context7 refs: Next.js docs above; no Supabase/Razorpay calls in this phase.

**Decisions (defaults, reversible):**
- D0-1: Standardize on `foodGst` (the declared interface field), NOT a `keptGst` alias. Two consumers + two tests are renamed.
- D0-2: Narrow `cancelOrder` result at the call site with `'data' in res` instead of refactoring the 250-line action's return type. A full discriminated-union refactor of `cancelOrder` is Phase 1+ work if ever needed; the call-site guard is type-safe and behavior-identical.

---

### Task 1: Rename `keptGst` → `foodGst` in consumers and tests

**Files:**
- Modify: `src/app/actions/trackActions.ts:117`
- Modify: `src/components/OrderTracker.tsx:170`
- Modify: `src/tests/unit/actions/trackActions.cancelPreview.test.ts:92,108`
- Modify: `src/tests/unit/components/OrderTracker.refundAmount.test.tsx:36`

- [ ] **Step 1: Fix `trackActions.ts:117`**

```ts
  return {
    stage,
    refundAmount: refund.refundAmount,
    keptDeliveryFee: refund.keptDeliveryFee,
    foodGst: refund.foodGst,
    totalAmount: Number(order.total_amount ?? 0),
  };
```

- [ ] **Step 2: Fix `OrderTracker.tsx:170`**

```tsx
  const previewRetainedText = cancelPreview
    ? cancelPreview.stage === 3
      ? `${formatINR(cancelPreview.keptDeliveryFee)} delivery fee and ${formatINR(cancelPreview.foodGst)} food GST are retained.`
      : cancelPreview.stage === 2
        ? `${formatINR(cancelPreview.keptDeliveryFee)} delivery fee is retained.`
        : cancelPreview.stage === 1 && cancelPreview.totalAmount > cancelPreview.refundAmount
          ? `${formatINR(cancelPreview.totalAmount - cancelPreview.refundAmount)} cancellation fee is retained.`
          : null
    : null;
```

- [ ] **Step 3: Update both test files** — replace the object key `keptGst: 23.81` with `foodGst: 23.81` in `trackActions.cancelPreview.test.ts` (2 occurrences: stage-2 and stage-3 expectations) and in `OrderTracker.refundAmount.test.tsx` (1 occurrence, the `preview` const). No assertion values change.

- [ ] **Step 4: Verify typecheck on these files**

Run: `npx tsc --noEmit`
Expected: exactly 2 remaining errors (the `res.data` pair at `track/order/[id]/page.tsx:163,165`). The two `keptGst` errors are gone.

### Task 2: Narrow the `cancelOrder` union at the call site

**Files:**
- Modify: `src/app/track/order/[id]/page.tsx:152-171`

- [ ] **Step 1: Rewrite `handleCancel`**

```tsx
  const handleCancel = async (reason?: string) => {
    const res = await cancelOrder(order.id, reason);
    if (res.success && 'data' in res && res.data) {
      setCancelPreview(null);
      setOrder((prev) =>
        prev
          ? {
              ...prev,
              order_status: 'cancelled',
              cancelled_by: 'customer',
              cancellation_stage:
                res.data?.cancellation_stage ?? prev.cancellation_stage,
              cancellation_refund_amount:
                res.data?.cancellation_refund_amount ?? prev.cancellation_refund_amount,
            }
          : null
      );
    }
    return res;
  };
```

Note: the already-cancelled arm of `cancelOrder` returns `{ success: true, message }` with no `data`; the guard above correctly skips the state patch for that arm (there is nothing to patch) and still returns `res` so the UI can proceed.

- [ ] **Step 2: Verify typecheck is clean**

Run: `npx tsc --noEmit`
Expected: exit 0, zero errors.

### Task 3: Tier-1 + Tier-2 verification

- [ ] **Step 1: Targeted unit tests**

Run: `npx vitest run src/tests/unit/actions/trackActions.cancelPreview.test.ts src/tests/unit/components/OrderTracker.refundAmount.test.tsx src/tests/unit/components/admin/CancelledOrdersClient.refundAmount.test.tsx src/tests/unit/actions/refund-fee-cap.test.ts`
Expected: all pass (18 tests approx).

- [ ] **Step 2: Lint**

Run: `npm run lint`
Expected: 0 errors (8 pre-existing warnings in unrelated files are acceptable).

- [ ] **Step 3: Build**

Run: `npm run build`
Expected: compile succeeds; static pages generate. This is the Phase 0 exit gate.

### Task 4: Commit hygiene — normalization + three disjoint commits

**Never** `git add -A` in this repo: `.gitattributes` `* text=auto` conflicts with `core.autocrlf` settings, so ~448 files show phantom `M` status.

- [ ] **Step 1: Normalize line endings as their own commit**

```bash
git add --renormalize .
git commit -m "chore: normalize line endings via .gitattributes text=auto"
```

After this, `git status --short` should collapse to the ~20 real files.

- [ ] **Step 2: Commit 1 — auth/proxy JWT-scope work** (this is the VC-2.2 fix; todo.md does not list it — keep it isolated)

```bash
git add src/lib/auth.ts src/proxy.ts src/lib/jwtSecrets.ts src/tests/unit/lib/proxy-session-key.test.ts
npx vitest run src/tests/unit/lib/proxy-session-key.test.ts
git commit -m "fix(security): scope proxy JWT verification to per-role secrets (VC-2.2)"
```

- [ ] **Step 3: Commit 2 — refund UI + tests**

```bash
git add src/lib/cancellation.ts src/lib/refundAmount.ts src/lib/refundExecution.ts src/app/actions/trackActions.ts src/app/actions/ownerActions.ts src/app/actions/orderActions.ts src/app/track/order/[id]/page.tsx src/components/OrderTracker.tsx src/components/admin/CancelledOrdersClient.tsx src/tests/unit/actions/ownerActions.test.ts src/tests/unit/actions/refund-fee-cap.test.ts src/tests/unit/actions/trackActions.cancelPreview.test.ts src/tests/unit/components/OrderTracker.refundAmount.test.tsx src/tests/unit/components/admin/CancelledOrdersClient.refundAmount.test.tsx
git commit -m "feat(refund): exact cancel preview + refund amounts, BUG-10 corrected (V-1..V-6 groundwork)"
```

- [ ] **Step 4: Commit 3 — docs + tracker**

```bash
git add docs/refund-core-fixes-bug-report.md docs/invisible-path-report.md docs/plans/ NEXT-SESSION-BUILD.md todo.md
git commit -m "docs: refund BUG-10 correction, plan documents, todo refresh"
```

Never stage: `.env` (gitignored — verify with `git check-ignore .env`), `.claude/`, `batch_todo.md` unless intended.

- [ ] **Step 5: Final guard**

Run: `git status --short` and `git log --oneline -5`
Expected: clean tree (or only intentionally-untracked scaffolding), 4 new commits on top of the previous 13.

---

## Behavioral Verification Criteria (VCs)

These are behavior proofs, not lint checks. Environment: `npm run dev` on localhost + throwaway Supabase + Razorpay **test** keys (rules of engagement in todo.md).

- **VC-P0-1 — Cancel flow still works end-to-end after the narrowing change.**
  Place a COD order via the real checkout, open `/track/order/<id>`, click Cancel Order → Yes, Cancel Order within the 30s window. Expect: ORDER CANCELLED heading; `orders` row has `cancellation_stage=0`; no 500s in server console. (Existing E2E `cod-cancel-window.spec.ts` test 1 covers this — run it.)
- **VC-P0-2 — Late-cancel copy and DB stage unchanged.**
  Run `npx playwright test src/tests/e2e/cod-cancel-window.spec.ts` tests 2–3. Expect: stage 1 persisted, refund amount ≤ total, owner bell delayed by grace window.
- **VC-P0-3 — Preview copy still renders with correct GST figure.**
  With a stage-2 online order (rider assigned, >30s old, GST 5%), the tracking page shows "You will get ₹500 back" and "₹45 delivery fee is retained." — identical strings as before the rename (the rename is invisible to users).
- **VC-P0-4 — No phantom files committed.**
  `git show --stat HEAD~3` (normalization commit) contains only line-ending churn; `git diff HEAD~3 HEAD~2 --stat` shows only the 4 auth/proxy files.
- **VC-P0-0 — Build and typecheck green (the phase's primary gate).**
  `npx tsc --noEmit` exits 0 with no output; `npm run build` exits 0.

## Goal-Session Verification Map

Each row becomes one `goal_complete.checks` entry (command + exit code) or `criteria` entry (evidence paste). A goal is complete only when every row passes.

| VC | Check command | Pass condition | Evidence to paste |
|---|---|---|---|
| VC-P0-0 | `npx tsc --noEmit` | exit 0, empty stdout | command + exit code |
| VC-P0-0 | `npm run build` | exit 0, "Compiled successfully" | last 5 build lines |
| VC-P0-1 | `npx playwright test src/tests/e2e/cod-cancel-window.spec.ts -g "in-window"` | exit 0, 1 passed | playwright summary line |
| VC-P0-2 | `npx playwright test src/tests/e2e/cod-cancel-window.spec.ts -g "grace|bell"` | exit 0, 2 passed | playwright summary line |
| VC-P0-3 | `npx vitest run src/tests/unit/components/OrderTracker.refundAmount.test.tsx src/tests/unit/actions/trackActions.cancelPreview.test.ts` | exit 0 — exact copy strings (₹500 / ₹45 / ₹23.81 GST) are asserted in these tests | vitest summary |
| VC-P0-4 | `git show --stat HEAD~3` then `git diff HEAD~3 HEAD~2 --name-only` | first shows churn-only commit; second lists exactly `src/lib/auth.ts, src/lib/jwtSecrets.ts, src/proxy.ts, src/tests/unit/lib/proxy-session-key.test.ts` | pasted outputs |
| (all) | `npm run lint` | exit 0, 0 errors (warnings pre-existing OK) | lint tail |

Manual-observation details not covered by a test (e.g. "no 500s in server console") are satisfied by the E2E run above (Playwright fails on 5xx page states) — note that in the evidence string.
