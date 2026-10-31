# Phase 4 — Security / Ops Verification Runbook (VC-1.1…VC-OPEN-2, P6/P8/P21)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal-session kickoff** — paste into `goal_set` when running this plan as a goal:

- **objective:** Execute `docs/plans/2026-10-26-phase4-security-ops-verification-PLAN.md` task-by-task in order — artifact + CI secret scans, anon RLS/RPC probe, dish-ratings migration apply, logout-race fix, quoteOrder throttle, push-scoping verification; Task 8 (VC-1.1 rotation/purge) is APPROVAL-GATED: prepare, never run without explicit user confirmation.
- **successCriteria:** Every row of "Goal-Session Verification Map" (bottom of this file) passes — canary secret FAILS the scan then clean tree passes, probes show anon denied on all privileged RPCs (only `rider_locations` exception), throttle + push-scoping tests green, 5× green logout-race runs, tier-3 gate + 15/15 smoke — with every tracker item closed-with-evidence or dated accepted-risk in `todo.md`.
- **constraints:** localhost + throwaway Supabase + Razorpay test keys only (rules of engagement in todo.md); never stage `.env`/`.claude`; no `git add -A`; Task 4 needs the user's DB URL/consent and Task 8 needs explicit approval — pause (goal_block) at those gates; on any red gate, stop and report.

**Goal:** Close every open security-tracker item with hard evidence (command output, probe result, or a recorded accepted-risk decision) — no code-feature work; this is a verification runbook with a few small, well-scoped fixes.

**Architecture:** Each task = one tracker item, one real probe, one evidence record appended to todo.md. Items that need live-key rotation or history rewrite are gated behind explicit user approval (destructive / irreversible). Environment per rules of engagement: localhost + throwaway Supabase + Razorpay test keys; never probe a live deployment.

**Tech Stack / References:**
- Supabase RLS + grants — https://supabase.com/docs/guides/database/postgres/row-level-security
- Supabase CLI migrations (`supabase db push`) — https://supabase.com/docs/guides/local-cli
- Next.js build output tracing — https://github.com/vercel/next.js/blob/canary/docs/01-app/02-guides/migrating-to-cache-components.mdx
- `git filter-repo` — https://html-symbols.com/git-filter-repo (official docs: https://github.com/newren/git-filter-repo/blob/main/README.md)

**Decisions (defaults, reversible):**
- D4-1: VC-1.1 (rotate + purge history) is **approval-gated** — it rewrites history and requires the user to rotate real keys. Plan the steps; execute only on explicit consent.
- D4-2: P21 (Redis/Upstash) stays a **recorded accepted risk** for single-instance deployment unless the user opts into Redis; no code.
- D4-3: P6 (`quoteOrder`) gets the same in-memory `rateLimit` treatment as other public actions (no Redis dependency) + a license gate if the licensing helper already exists.
- D4-4: Evidence format: each task appends to `todo.md` a `Status: DONE` line + command + date. An item without recorded evidence stays OPEN.

---

### Task 1: VC-1.2 — Installer/build artifact credential scan

- [ ] **Step 1: Add `.env` to output tracing exclusions** in `next.config.ts` `outputFileTracingExcludes` (add `'.env*'`, `'.env*'` patterns to the existing array).
- [ ] **Step 2: Build + scan**

```bash
npm run build
rg -il "JWT_SECRET|CRON_SECRET|SUPABASE_SERVICE_ROLE|razorpay_key_secret" .next/ --max-count 1
rg -il "sk_test|rzp_(live|test)_\w{16,}" .next/ || echo "clean"
```

Expected: no match inside `.next/` for secret *values*; key *names* may appear only in server bundles for env lookups (`process.env.JWT_SECRET` string is fine — values must not appear).
- [ ] **Step 3: Electron/Android artifacts** — if a release exists, run the same `rg` over `release/` and the unpacked APK contents; record results.
- [ ] **Evidence:** append to todo.md under VC-1.2 with the command + date.

### Task 2: VC-1.3 — CI secret scan

- [ ] **Step 1: Add a scan job to `.github/workflows/build-apk.yml`** (or a new `security.yml`):

```yaml
  secret-scan:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - uses: actions/setup-python@v5
        with: { python-version: '3.12' }
      - name: Repo + build-output secret scan
        run: |
          pip install ripgrep
          python .opencode/scripts/security_scan.py --fail-on-match || exit 1
      - name: Unit env-audit tests
        run: npx vitest run src/tests/unit/security/env-audit.test.ts
```

(Adjust to the actual `security_scan.py` CLI contract — read it first; if it lacks `--fail-on-match`, add the flag or use `&& ! grep -q MATCH` semantics.)
- [ ] **Step 2: Verify locally** that the same two commands exit 0 on a clean tree and exit 1 when a dummy `sk_test_` string is planted in a scratch file.
- [ ] **Evidence:** link the first green CI run + the local negative test.

### Task 3: VC-4.5 — anon RLS/RPC probe

- [ ] **Step 1: Run the existing probe against the throwaway project:**

```bash
node scripts/test_db_probes.mjs
node scripts/check_realtime.js
```

- [ ] **Step 2: Assert the sensitive list.** For every privileged RPC (`settle_rider_week`, `force_close_stale_returns`, `deliver_order`, `ensure_return_otp`, `db_now`): anon `has_function_privilege` must be false. `rider_locations` anon SELECT + realtime is the **known accepted exception** (batch_todo P1) — confirm it is still only that one, re-check nothing new appeared.
- [ ] **Step 3:** If any privileged RPC grants anon — file it as a new tracker item; do not hot-fix silently.
- [ ] **Evidence:** probe output pasted into todo.md under VC-4.5.

### Task 4: VC-OPEN-1 — apply `harden_dish_ratings.sql` to the live DB

- [ ] **Step 1:** `supabase db push --db-url "$SUPABASE_DB_URL"` (or dashboard SQL editor) applying `supabase/migrations/20261019000000_harden_dish_ratings.sql`.
- [ ] **Step 2: Verify in the same DB:**

```sql
SELECT relname, relrowsecurity FROM pg_class WHERE relname = 'dish_ratings';
SELECT grantee, privilege_type FROM information_schema.role_table_grants
  WHERE table_name = 'dish_ratings';
SELECT confrelid::regclass FROM pg_constraint WHERE conname LIKE '%rating_display_threshold%';
```

Expected: RLS on; grantees only `service_role`; check constraint present.
- [ ] **Evidence:** query output in todo.md. (Deployment step — needs the user's DB URL/consent.)

### Task 5: VC-OPEN-2 — rider logout offline race

- [ ] **Step 1: Reproduce deterministically:** `npx playwright test src/app/rider/dashboard/page.test.tsx --workers=1` (Vitest path — use `npx vitest run src/app/rider/dashboard/page.test.tsx`; if it's a Playwright-matrix flake, run the single spec with `--workers=1`).
- [ ] **Step 2: Fix the race if confirmed** — the logout handler must await `setRiderOnline(..., false)` before `push('/rider/login')` (or fire it in a `beforeunload`-safe way and assert on the awaited call). Keep the fix minimal; rerun the test 5× to prove stability.
- [ ] **Evidence:** 5 consecutive green runs recorded.

### Task 6: P6 — `quoteOrder` throttle

- [ ] **Step 1:** In `orderActions.ts` `quoteOrder` (lines ~300-324), add the same pattern used by tracking reads:

```ts
  const limit = rateLimit(`quote_${await clientKey()}`, 20);
  if (!limit.allowed) {
    return { success: false, error: 'Too many quote requests. Try again shortly.' };
  }
```

(Read `clientKey`-equivalent from the existing route helpers — reuse, don't duplicate; if quoteOrder lacks a headers() import, mirror trackActions' `clientKey()`.)
- [ ] **Step 2:** Add a unit test asserting the rate limiter is consulted and a blocked limiter returns the error shape. Run targeted tests + lint + build.
- [ ] **Step 3:** Re-assess P21 (Redis) afterward — with P6 using in-memory limiting, record D4-2 as the accepted-risk decision in todo.md.

### Task 7: P8 — verify push-token scoping

- [ ] **Step 1:** `npx vitest run src/tests/unit/actions/pushSubscriptionActions.test.ts` (write the missing ownership test if absent: rider B cannot register/delete rider A's token).
- [ ] **Step 2:** Manual two-rider probe on localhost (two browser profiles): B's dashboard must not remove A's subscription row. Record result.

### Task 8: VC-1.1 — key rotation + history purge (APPROVAL-GATED)

**Requires explicit user confirmation before running. Steps for the record:**

1. Inventory: `git log --all -p -- .env | rg "^\\+" | rg "SECRET|KEY"` and `.env` keys list. Identify every secret ever committed (JWT_SECRET, Supabase keys, Razorpay test keys, Google Maps key).
2. Rotate each in its provider console (Supabase → new anon/service keys + JWT secret; Razorpay → regenerate test keys; Google → restrict + rotate).
3. Purge: `git filter-repo --invert-paths --path .env` (or `--replace-text` for embedded values) on a fresh clone; force-push; all collaborators re-clone. Verify: `git log --all --full-history -- .env` → empty.
4. Re-run the Task 1 scan on a fresh clone.
5. Evidence: rotation confirmations + post-purge `git log` output. Record in todo.md.

### Task 9: Final sweep

- [ ] Tier 3 gate: `npm run lint && npm run test && npm run build`.
- [ ] `npm run test:e2e:smoke` → 15/15.
- [ ] Commit: `chore(security): CI secret scan, quoteOrder throttle, artifact scan wiring (VC-1.2/1.3, P6)`; evidence updates as `docs: security tracker evidence 2026-10-26`.

---

## Behavioral Verification Criteria (VCs)

- **VC-P4-1 — Secrets cannot ship:** a planted `sk_test_*` string in a scratch file inside `.next/`-tracked paths FAILS the CI scan; removing it makes CI green. Proven locally first.
- **VC-P4-2 — Anon cannot call privileged RPCs:** probe output shows `permission denied` for `settle_rider_week` / `force_close_stale_returns` / `deliver_order` as anon; only `rider_locations` read remains (documented exception).
- **VC-P4-3 — Quote abuse is throttled:** 25 rapid `quoteOrder` calls from one IP → first ~20 succeed, rest return the rate-limit error shape; no Google Routes spend beyond the earlier calls (billable-call guard).
- **VC-P4-4 — Push scoping holds:** rider B's client cannot mutate rider A's push token (unit + manual).
- **VC-P4-5 — History is clean (post-approval):** `git log --all --full-history -- .env` empty on the re-pushed repo; fresh clone scan finds no secret values.
- **VC-P4-6 — Every tracker item ends with evidence or a dated accepted-risk note** — nothing silently closed.

## Goal-Session Verification Map

Each row becomes one `goal_complete.checks` entry (command + exit code) or `criteria` entry (evidence paste). A goal is complete only when every row passes.

| VC | Check command | Pass condition | Evidence to paste |
|---|---|---|---|
| VC-P4-1 | Canary: add a scratch file containing `sk_test_canary` under a scanned path → `python .opencode/scripts/security_scan.py --fail-on-match` exits NON-ZERO with a finding; remove canary → exit 0. Then push and check the CI job green | negative test fails, clean tree passes, CI job green | both local runs + CI job URL/status |
| VC-P4-2 | `node scripts/test_db_probes.mjs` + `node scripts/check_realtime.js` | output shows anon denied on `settle_rider_week` / `force_close_stale_returns` / `deliver_order` / `order_return_otps`; `rider_locations` anon read is the ONLY exception | probe output lines |
| VC-P4-3 | `npx vitest run` on the Task 6 throttle test (rate limiter consulted; blocked limiter returns the error shape) | exit 0 | vitest summary |
| VC-P4-4 | `npx vitest run src/tests/unit/actions/pushSubscriptionActions.test.ts` (rider B cannot mutate rider A's token) | exit 0 | vitest summary; manual two-rider probe result noted |
| VC-P4-5 | `git log --all --full-history -- .env` → empty; fresh clone + `rg -n "<rotated-secret-values>" .` → no matches | both empty | pasted outputs (APPROVAL-GATED) |
| VC-P4-6 | Manual checklist: `git diff todo.md` shows every tracker item flipped to closed-with-evidence or dated accepted-risk | no item silently closed | pasted diff |
| (all) | `npm run lint && npm run test && npm run build` + `npm run test:e2e:smoke` | exit 0; 15/15 smoke | tails |
