# Phase 2 — Wave 1 import (through `v0.2.0`)

**Commit range:** `8cf7d80..1f8bf31`
**Workflow:** Actions → Source import → `phase=wave1`
**Precondition:** Phase 1 preflight green. **This phase changes product code** —
run it only after the Phase 1 checklist is complete.

## What the workflow has already done when the agent starts

1. Full-history checkout of `master` (no shallow clone).
2. Fetched source A into a temporary remote, then removed the remote.
3. `git replace --graft 5342114 8cf7d80` (local replace ref; never pushed) and
   asserted `merge-base(master, 1f8bf31) = 8cf7d80`.
4. Created branch `import/source-common-wave1-r<run>` from `origin/master`.
5. `git merge --no-commit --no-ff 1f8bf31`.
6. Applied `.github/import/exclusions.list`: tenant-core and clone/license/docs
   paths restored to B; A-added excluded paths removed.
7. Left the remaining unmerged paths in `$RUNNER_TEMP/merge-conflicts.txt`.

A local dry run (2026-12-01) of the same scripts left exactly six conflicts:
`scripts/apply_migrations.mjs`, `src/app/actions/ownerActions.ts`,
`src/lib/homeMenu.ts`, `src/tests/unit/actions/adminActions.test.ts`,
`src/tests/unit/lib/homeMenu.test.ts`, `vercel.json`. Treat that as the
expected set; a different set means the merge input changed and deserves a
second look.

The agent resolves what is left, completes the phase tasks below, runs the
gates, and commits locally. The workflow then re-runs the gates, applies the
guard, and (unless `dry_run`) pushes and opens a draft PR.

## Agent tasks

1. **Resolve remaining conflicts** using the conflict protocol table. Never
   hand-merge `database.types.ts` (restore B's copy; the workflow DB step
   regenerates it) or `package-lock.json` (regenerate it from the merged
   `package.json` with `npm install --package-lock-only`).
2. **Apply the mixed-commit hunk rules** (wave 1 mixed commits): keep the
   product hunks, drop every license/clone hunk, and keep B's tenant plumbing.
   If a hunk imports a license/clone module into a shared file, keep B's side.
3. **Renumber and adapt migrations** per the migration table. Adaptation is
   code, not just a rename: `restaurant_settings_cancellation_fee` must target
   `restaurant_settings_v2` keyed by `restaurant_id`, never the old singleton.
4. **Confirm `orders.restaurant_id` is present** — it is already in B
   (`20260930000000_orders_restaurant_id.sql`; the generated types carry the
   `orders_restaurant_id_fkey`). Do **not** create
   `20261111000007_order_restaurant_id.sql`; the column and backfill exist.
5. **Scope new queries/actions to the tenant.** New order/pickup/refund/earning
   actions resolve the tenant via `requireTenant()` and verify order ownership;
   never trust a client-supplied `restaurant_id`. Do not add RPCs to
   `TENANT_RPCS` in this phase (that is P2/M7 work); if a new RPC is used, add a
   phase-labelled `DEBT_ALLOWLIST` entry instead.
   - The ported order-settings trio (`auto_reject_minutes`, `cancellation_fee`,
     `min_order_amount`) lives in `restaurant_settings_v2`, keyed by
     `restaurant_id`. `getRestaurantSettings()` must overlay the current
     tenant's v2 row so `OrderSettingsForm` reads it;
     `updateAutoRejectMinutes`, `updateCancellationFee`, and
     `updateMinOrderAmount` write v2 for `requireTenant().id`.
   - `src/lib/orderSettings.ts` `loadCancellationFee()` takes the order's
     `restaurant_id` and reads v2. All three callers (`adminActions.ts`,
     `orderActions.ts`, `trackActions.ts`) pass the order's tenant; never read
     `restaurant_settings` with `id = 1` on this path.
   - `20261111000100_auto_cancel_refund_amount.sql` is **not** unchanged: its
     `auto_reject_expired_orders()` body must join each order's tenant row in
     `restaurant_settings_v2` for `auto_reject_minutes` and `cancellation_fee`,
     so A's settings never apply to B's orders.
6. **Add wave-1 migrations to `scripts/apply_migrations.mjs`** in dependency
   order, and drop the hardcoded pre-SaaS coordinates that no longer apply.
7. **Remove the legacy owner-OTP path**: delete
   `src/components/owner/PickupOtpPanel.tsx` and
   `src/tests/unit/components/PickupOtpPanel.test.tsx`, plus
   `getOrderPickupOtp`, `verifyPickupOtpByOwner`, and all
   `awaiting_pickup_otp` usage. Grep for dangling imports. Both the file
   deletion and the destructive `drop_awaiting_pickup_otp_status` migration are
   approval-gated (see below).
8. **Regenerate `package-lock.json`** after merging `package.json`; do not
   hand-edit it.
9. **Update `scripts/verify-scheduler.mjs`** for the merged `vercel.json`
   (A adds `recover-refunds`, `reconcile-payments`, `returns-sla`,
   `reconcile-webhook-events`); keep any B-specific scheduler expectations.
10. **Run the gates you can.** `npm run lint`, `npm run verify:static`, and
    `npm run test` must pass. `npm run typecheck` / `npm run build` may fail
    only where the new migrations add columns/tables; see the type-failure
    policy below. Stage and commit locally with
    `chore(import): wave 1 — <summary>`.

## Type-failure policy

The workflow regenerates `src/types/database.types.ts` from the merged schema
only after your commit. Do not hand-edit that file and do not hand-add columns.
If `typecheck`/`build` fails **only** on types introduced by the new migrations
(the DB step will supply them), commit the merge and say so in the commit body.
Every other type/lint/test failure must be fixed before committing.

## Conflict protocol

| File | Rule |
|---|---|
| `src/types/database.types.ts` | Never hand-merge. It auto-merged in the dry run; restore B's copy (`git restore --source=origin/master -- src/types/database.types.ts`). The workflow's DB step regenerates it from the merged schema before the quality gates. Do not hand-add columns. |
| `src/app/actions/ownerActions.ts` | **Whole-file conflict (observed in the dry run).** Start from B's `verifyAdminSession()` version and port A's behaviour hunks: pickup-code mint/get/verify (A's `getOrderPickupCode`/`mintPickupCode`; delete B's `verifyPickupOtpByOwner`/`getOrderPickupOtp`), refunds/returns, `updateCancellationFee`/`updateMinOrderAmount`, rider payout/settlement, route/ETA, printing. Keep B's admin-session guard; for every ported order/earning/refund action resolve `requireTenant()` and verify `order.restaurant_id === tenant.id`. Do not import A's singleton `restaurant_settings.eq('id', 1)` reads for the ported settings; use `restaurant_settings_v2` per task 5. |
| `src/app/actions/adminActions.ts` | Auto-merged in the dry run, but review it: A's hunks add `loadCancellationFee()` and cancellation-stage writes. Keep B's `requireTenant`/`tenantDb` imports and pass the order's `restaurant_id` to `loadCancellationFee`. |
| `src/lib/homeMenu.ts` | Keep B's `loadHomeMenuForTenant(tenantId)` (it filters `.eq('restaurant_id', tenantId)`); add A's `MENU_ITEM_PERF_COLUMNS` to its select; keep tenant-namespaced cache keys. Do not restore A's singleton `loadHomeMenu()`. |
| `src/tests/unit/actions/adminActions.test.ts` | Base B's tenant setup; add A's behavior tests; remove OTP tests. |
| `src/tests/unit/lib/homeMenu.test.ts` | Tenant cache key + A's new-column expectations. |
| `.env.example` | Union of both sides; no real values. |
| `package.json` | Merge dependencies and scripts. Keep `typecheck` and `verify:static`; add A's `test:watch`/`test:changed`/`test:progress`; add `otpauth`/`@capacitor/splash-screen` only where the wave needs them; move `electron-printer` to optional if A did. Bump `next` only after reading `node_modules/next/dist/docs/` for breaking changes. |
| `package-lock.json` | Do not apply A's diff. Merge `package.json`, then `npm install --package-lock-only` and `npm ci`. |
| `scripts/apply_migrations.mjs` | Merge A's ordering with B's tenant migrations; keep B's `pg`/dotenv preamble and `app_settings` cleanup. Insert `20261101000001_webhook_event_status_lifecycle.sql` after `20261031000001_owner_delivery_override.sql` and before `20261111000000_tenant_registry.sql`. Drop A's hardcoded coordinates. |
| `vercel.json` | Modify/delete conflict: B has no file at HEAD; A adds one (`region: bom1`, crons `recover-refunds`, `reconcile-payments`, `returns-sla`, `reconcile-webhook-events`). Take A's file in wave 1; wave 2 merges the cron lists. Do not add a Vercel region if B does not deploy there. |
| `next.config.ts`, `scripts/check-static-gates.mjs` | Merge; keep B's tenant gates intact. |
| `scripts/check-clone-license.mjs`, `scripts/verify-clone-names.mjs` | Keep B's versions; no changes. |
| `README.md`, `AGENTS.md`, `batch_todo.md` | Keep B's. |
| CI configs (`.github/workflows/ci.yml` and friends) | Union; keep B's required steps and the `typecheck` step. |

## Migration renumbering (wave 1)

| Source A file | New file in B | Notes |
|---|---|---|
| `20261101000001_webhook_event_status_lifecycle.sql` | unchanged | **Confirmed in range** (A lists it at `1f8bf31`). It only touches `webhook_events`; import it in wave 1 and insert it after `20261031000001_owner_delivery_override.sql`. |
| `20261026200000_return_penalty_evidence.sql` | `20261111000003_return_penalty_evidence.sql` | Rename only. |
| `20261101000002_order_pickup_codes.sql` | `20261111000004_order_pickup_codes.sql` | Rename only. |
| `20261106000000_rider_entered_pickup_otp.sql` | `20261111000005_rider_entered_pickup_otp.sql` | Rename only. |
| `20261111000000_restaurant_settings_cancellation_fee.sql` | `20261111000006_restaurant_settings_cancellation_fee.sql` | **Adapt**: add `cancellation_fee` to `restaurant_settings_v2` (+ non-negative check), never the singleton. |
| `20261111000100_auto_cancel_refund_amount.sql` | unchanged | **Adapt the function body**: per-tenant v2 reads (task 5), not `restaurant_settings WHERE id = 1`. |
| `20261112000000_rapido_cod_settlement.sql` | unchanged | Verify `restaurant_id` present (it is on `orders`); keep the settlement key tenant-scoped. |
| `20261112000100_drop_awaiting_pickup_otp_status.sql` | unchanged | **Destructive — approval-gated.** Do not apply to any live DB. |

Do **not** create `20261111000007_order_restaurant_id.sql`: `orders.restaurant_id`
is already in B (`20260930000000_orders_restaurant_id.sql`).

Dependency order: `20261101000001` → `20261111000000` → `...000001` →
`...000002` → `...000003` → `...000004` → `...000005` → `...000006` →
`20261111000100` → `20261112000000` → `20261112000100`.

## Approval gates

- The destructive `20261112000100_drop_awaiting_pickup_otp_status.sql` is
  applied only to the throwaway DB by CI. Its PR entry must be explicitly
  approved before merge. If approval is absent, keep the migration file and the
  legacy column (do not drop) and open the PR with the gate noted.
- Removing the legacy OTP path deletes
  `src/components/owner/PickupOtpPanel.tsx` and
  `src/tests/unit/components/PickupOtpPanel.test.tsx`. The PR must list every
  deleted file, and a human confirms the deletion before merge; the agent never
  deletes directly on `master`.
- No changes to the approval-gated files `src/lib/razorpay.ts`,
  `src/lib/razorpayCredentials.ts`, `src/app/api/webhook/razorpay/**`,
  `src/app/actions/paymentSettingsActions.ts`, `src/lib/auth.ts`,
  `src/lib/jwtSecrets.ts`, `src/app/actions/authActions.ts`,
  `src/lib/supabaseAdmin.ts`, or tenant/auth logic in `src/proxy.ts` in this
  phase. If a wave-1 hunk requires one, stop and report it.

## Behaviour-based verification criteria

| ID | Behaviour | Verification | Pass condition |
|---|---|---|---|
| V2.1 | Wave 1 is replayed as history, not copied as a snapshot. | `git log --merges -1 --format=%P` contains `1f8bf31`; merge-base asserted. | Second parent present; exit 0. |
| V2.2 | B's tenant boundary still holds after the merge. | `npm run verify:static`; tenant-core diff vs `origin/master`. | Gate green; diff empty. |
| V2.3 | Excluded source work and assets are absent. | Manifest diff check in `guard.sh`. | Exit 0. |
| V2.4 | A rider picks up an order with a pickup code, a wrong code cannot, and the code prints on the ticket. | Integration/E2E: ready order → rider submits code → `picked_up`; wrong code rejected + lockout; printer payload contains the code; `getOrderPickupOtp`/`PickupOtpPanel`/`awaiting_pickup_otp` absent. | Tests pass; grep empty. |
| V2.5 | Rider earnings and settlements are computed per tenant. | Integration: deliver an order in tenant A → earning row for A; weekly settlement sums only A's orders; `(restaurant_id, rider_id, week_start)` unique. | Tests pass; no cross-tenant rows. |
| V2.6 | Refunds/returns follow the imported transitions without crossing tenants. | Integration in A and B: cancel → refund row + status transition; return request → evidence upload → accept/reject; assert B's rows and settings unchanged. | Statuses match the merged migration constraints; no B row touched. |
| V2.7 | Cancellation fee is read per tenant. | Set different v2 fees for A and B; `getRestaurantSettings()` and `loadCancellationFee(order.restaurant_id)` return the order's tenant's fee; cancel an order in A; assert A's fee and B's unchanged settings. | Integration/manual pass; no singleton fee read remains. |
| V2.8 | Auto-cancel refund amount is read per tenant. | Run `auto_reject_expired_orders()` over stale orders from A and B with different `auto_reject_minutes`/`cancellation_fee`; assert each order gets its own tenant's values. | Integration pass; no cross-tenant value applied. |
| V2.9 | Batches combine only same-tenant orders. | Attempt to join an A order and a B order to one batch. | Rejected; same-tenant combine works. |
| V2.10 | Migrations apply cleanly on a fresh DB and incrementally on the pre-import schema. | Workflow DB step: full chain on the throwaway DB; manual incremental on a snapshot of the pre-import schema. | Both clean; no reset required. |
| V2.11 | No A-only license/clone code entered shared files. | Grep shared `src/app` and `src/lib` for imports of A-only modules (`LicenseLock`, `PlanUsage`, `RenewalCard`, `plans`, `config/restaurant`). | No matches. |
| V2.12 | The scheduler config is real and verified. | `npm run verify:scheduler` (B has no `vercel.json` at HEAD; A adds one) and assert the four imported crons exist. | Exit 0; `recover-refunds`, `reconcile-payments`, `returns-sla`, `reconcile-webhook-events` present. |
| V2.13 | No new `any` entered the diff. | `git diff origin/master..HEAD` grep for explicit `any` (lint/typecheck do not enforce it). | No new explicit `any`. |

## Exit criteria

- All V2 behaviour VCs pass.
- Workflow quality gates (lint, typecheck, unit, build) exit 0.
- `verify:static` green; tenant core and exclusions byte-identical to
  `origin/master`.
- Migrations clean on fresh and incremental runs.
- Draft PR opened; approval recorded for the destructive migration.
- Human merges Wave 1 to `master` (squash **disabled** — the merge commit and
  its second parent must survive; use a merge commit).

## Rollback

- Before merge: close the PR and delete the run branch.
- After merge: revert the merge commit (`git revert -m 1 <sha>`) or reset
  `master` to `pre-import-2026-11-30` if nothing else landed. The tag is the
  authoritative rollback point.
