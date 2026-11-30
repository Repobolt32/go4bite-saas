# Import Common Source Work into the Multi-Tenant Fork

## Context

The repo at `E:\desktop\goodrest-claude` (fork B) was cut from the original single-tenant product at `E:\desktop\go4bite\go4bite-code` (source A) on 2026-10-31. B has since implemented only the P1 tenant foundation (proxy slug resolution, tenant libs, tenantDb gatekeeper, 3 SaaS migrations, static gate, A-vs-B tests). The source has moved on by **138 commits**, of which **114 are common product work** unrelated to the clone-per-restaurant model: rider earnings/settlements, pickup-code replacement, refunds/returns, printing, auth hardening/TOTP 2FA, delivery handover codes, WhatsApp outbox, tracking links, webhook lifecycle, performance, Electron/Android fixes, and their tests.

The goal is to bring that common work into B **without** importing the clone/license machinery and **without** clobbering B's tenant layer. Doing this before continuing the tenant conversion (P2+) avoids converting the same action files twice: B's static gate already allowlists most order/offer/rating actions as future-phase debt.

**User decisions locked:**
1. **Two waves** — Wave 1 through source tag `v0.2.0` (`1f8bf31`, 2026-11-18); Wave 2 through source HEAD `85e9e30` (2026-11-27 security/integration batch).
2. **Migrations adapted per-tenant** — renumber colliding/out-of-order migrations; rewrite singleton-dependent ones against `restaurant_settings_v2` / per-tenant `owner_totp`.
3. **Exclude the uncommitted batch-dissolution feature** in A's working tree (24 files, 2026-11-30).
4. **Plan only** — no implementation until explicit approval.

## Ground truth (verified)

- The repos share **no commit history**. A has no `ddd6d9c`; B's import root `5342114` content corresponds to A `8cf7d80` (2026-10-31). A's history was rewritten/rebased at some point (oldest commit `938ac8e`).
- A: branch `main`, HEAD `85e9e30`, 602 commits, dirty working tree (excluded batch feature). Tags: `v0.2.0` → `1f8bf31` (2026-11-18), `v0.1.0` → `9910270`.
- B: branch `master`, HEAD `d310373`, 17 commits total (import root + 2 + 14 SaaS commits). Working tree has an **uncommitted docs reset**: 427 deletions, 14 modifications, 2 untracked dirs (`.scratch/`, `docs/agents/`).
- No unmerged common work exists on any A branch or remote (`aws/*` all contained; only `wip/rider-ui-restructure-2026-11-07` has one parked WIP commit, excluded).
- Content diff (excluding `node_modules`, `out`, `artifacts`, `.next`, `.opencode`, `.agents`, `.kiro`, `.scratch`, `docs/agents`): 885 common files, 267 differ — **247 changed only in A, 6 only in B, 14 on both sides**. 255 A-only paths (83 tests, 23 `src/lib`, 17 migrations incl. 3 renamed duplicates, 11 `src/app` routes, 4 components, 2 actions, Electron/Android, CI/security workflow, `vercel.json`).
- Commit classification of `8cf7d80..main`: **114 COMMON, 18 DOCS/AGENT, 4 MIXED** (`3a28693` e2e specs + clone spec; `1365309` QA hardening + license/clone; `17be5e7` perf + clone docs; `3537362` Razorpay spec + license-lock spec), **2 TENANT** (`1962081` license layer, `85ca798` clone hardening), plus `2c41f9a` (license migration pointer only) to skip.

## Non-negotiable exclusions

**Tenant core — never overwrite (B-only files):**
`src/proxy.ts`, `src/app/page.tsx`, `src/lib/tenant.ts`, `src/lib/tenantDb.ts`, `src/lib/tenantSlug.ts`, `scripts/check-tenant-scoping.mjs`, `supabase/migrations/20261111000000_tenant_registry.sql`, `20261111000001_restaurant_settings_v2.sql`, `20261111000002_catalog_tenancy.sql`, `src/tests/integration/tenancy/**`, `src/tests/unit/lib/proxy-tenant.test.ts`, `tenant.test.ts`, `tenantDb.test.ts`, `src/tests/e2e/e2eMenuSeed.ts`, `global-setup.ts`, `src/tests/unit/lib/middleware.test.ts`.

**Clone/license machinery — exclude A's versions:**
`src/lib/license.ts`, `src/app/actions/licenseActions.ts`, `src/lib/plans.ts`, license UI (`LicenseLock.tsx`, `RenewalCard.tsx`, `PlanUsageBanner/Panel`, `admin/plan`), `src/app/actions/onboardingActions.ts`, `src/components/setup/OnboardingForm.tsx`, `config/restaurant.ts`, `scripts/clone.mjs`, `scripts/lib/clone-lib.mjs`, `scripts/verify-clone-names.mjs`, `scripts/check-clone-license.mjs`, `redirect-app/**`, `tests/clone-identity.spec.ts`, clone/license docs and SQL (`CLONE-ONBOARDING.md`, `clone-config.sql`, `central-license-*.sql`, `license-ops.md`, `onboarding-intake.md`), and the license portions of `src/app/admin/login/page.tsx` + `layout.tsx`.

**Agent/docs/planning trees — exclude A's versions:**
`.agents/`, `.kiro/`, `.claude/`, `.planning/`, `.mcp.json`, `AGENTS.md`, `GEMINI.md`, `GOAL.md`, `todo.md`, `batch_todo.md`, `docs/plans/`, `docs/specs/`, `docs/archive/`, `docs/superpowers/**`, `scripts/link-agent-skills.mjs`, `skills:link`.

**Migrations:** the 3 byte-identical renamed duplicates (`20260918000001_license_table.sql`, `20260920000003_simplified_batch_rule.sql`, `20260920000004_rider_offer_rejections.sql`) — B already has them under older names.

**Other:** A-only brand assets (`public/rider-logo*.png`), A's uncommitted batch-dissolution feature.

## Strategy: two 3-way merges via a local graft

Cherry-picking 114 commits is unnecessary. Because B's root is a content snapshot of A `8cf7d80`, a **local replace ref** can connect the histories, letting git compute a correct 3-way merge of the whole range at once:

```
git remote add source E:\desktop\go4bite\go4bite-code
git fetch source main --tags
git replace --graft 5342114 8cf7d80      # local-only, never pushed
git merge-base master 1f8bf31            # must equal 8cf7d80
```

- `git replace --graft 5342114 8cf7d80` makes B's import root appear to descend from A's baseline. Merge-base becomes `8cf7d80`, so the merge diff is exactly A's work since the fork.
- Wave 1: `git merge --no-commit --no-ff 1f8bf31`.
- Wave 2: `git merge --no-commit --no-ff 85e9e30` (after wave 1 is committed; merge-base is then `1f8bf31`, no graft needed).
- Git auto-merges the 247 A-only files; conflicts appear only on the 14 both-changed files and A's deletions of B-only files.
- Excluded changes that arrive through the merge are reverted **after** the merge, before committing, using an explicit exclusion manifest:
  - path exists in B's `HEAD` → `git restore --source=HEAD --staged --worktree -- <path>`
  - path added by A and excluded → `git rm -rf --ignore-unmatch <path>`
- The merge commit's second parent records A's checkpoint commit, so future imports from A merge naturally. After both waves, delete the replace ref (`git replace -d 5342114`); it is never pushed. Keep the `source` remote for future imports (document in `.scratch/multi-tenant-saas/spec.md`).

Why not cherry-pick: 114 patch applications, each touching excluded doc/agent paths, with conflicts on every action file B has modified. Why not snapshot replace: it clobbers B's tenant hunks in the 14 both-changed files.

## Phase 0 — preparation (no product change)

1. **Baseline verification on B** (record results before touching anything):
   `npm run lint`, `npm run typecheck`, `npm run verify:static`, `npm test`, `npm run build`. Integration only if a throwaway Supabase is configured (`npm run test:integration`).
2. **Tag the pre-import state** locally: `git tag -a pre-import-2026-11-30 -m "master before common-source import"` (never pushed). This is the hard rollback point for both waves.
3. **Commit the docs reset** on `master` so the tree is clean for merges. Include the 427 deletions, 14 modifications, and the new `.scratch/` + `docs/agents/` directories. Suggested message: `chore(docs): adopt Matt Pocock agent docs and retire pre-SaaS rule trees`.
4. **Create the working branch** `import/source-common` from `master`.
5. **Add source remote + fetch**, confirm A's HEAD is still `85e9e30` and its batch feature is still uncommitted, run the graft, verify `git merge-base master 1f8bf31` = `8cf7d80`. Before any push, confirm `git for-each-ref refs/replace` contains only the graft ref and is never included in a push.
6. **Build the exclusion manifest** (the lists above) as a shell array/file so it can be re-applied after each merge.

## Wave 1 — through v0.2.0 (`8cf7d80..1f8bf31`)

**Content:** rider earnings/settlements rewrite, pickup-code replacement (replaces owner OTP), refunds/returns + returns SLA, printing pickup codes, batch combine, cancellation fee ladder, COD settlement, perf work (`17be5e7`), Electron/Android shell fixes, CI/lockfile fixes, routing/distance upgrades, checkout/menu UI, and the tests that go with them.

**Excluded commits inside the range:** `1962081` (license layer), `85ca798` (clone hardening), `2c41f9a` (license migration pointer); mixed commits `17be5e7` (keep perf, drop clone docs/clone-lib hunks) and `3537362` (keep Razorpay spec change, drop license-lock spec). Docs/agent commits are reverted wholesale by the manifest.

**Migrations (8):** `20261026200000_return_penalty_evidence`, `20261101000002_order_pickup_codes`, `20261106000000_rider_entered_pickup_otp`, `20261111000000_restaurant_settings_cancellation_fee` (collision), `20261111000100_auto_cancel_refund_amount`, `20261112000000_rapido_cod_settlement`, `20261112000100_drop_awaiting_pickup_otp_status`, plus `20261101000001_webhook_event_status_lifecycle` **only if** its introducing commit is in this range (verify with `git log --diff-filter=A --format=%h -- <path>`; otherwise move it to wave 2).

**Renumbering** (after B's `20261111000002`, preserving relative order):
| Old | New |
|---|---|
| `20261026200000_return_penalty_evidence.sql` | `20261111000003_return_penalty_evidence.sql` |
| `20261101000002_order_pickup_codes.sql` | `20261111000004_order_pickup_codes.sql` |
| `20261106000000_rider_entered_pickup_otp.sql` | `20261111000005_rider_entered_pickup_otp.sql` |
| `20261111000000_restaurant_settings_cancellation_fee.sql` | `20261111000006_restaurant_settings_cancellation_fee.sql` |
| `20261111000100_auto_cancel_refund_amount.sql` | unchanged (sorts after `...000006`) |
| `20261112000000_rapido_cod_settlement.sql` | unchanged |
| `20261112000100_drop_awaiting_pickup_otp_status.sql` | unchanged |

**Adaptations required in wave 1:**
- `restaurant_settings_cancellation_fee` → add `cancellation_fee` to **`restaurant_settings_v2`** (per-tenant), not the legacy singleton. `auto_cancel_refund_amount` and `raise_auto_reject_default` (wave 2) must read `restaurant_settings_v2` keyed by the order's tenant. This requires `orders.restaurant_id` to exist: **pull forward the nullable `orders.restaurant_id` column + backfill from M4** as an early migration (`20261111000007_order_restaurant_id.sql`) if it is not already present. Verify B's schema first; if pulling it forward is unacceptable, defer the three singleton-settings migrations and their code paths to P2 and say so explicitly in the merge commit.
- `20261112000100_drop_awaiting_pickup_otp_status` is **destructive** (moves rows to `ready`, shrinks the status CHECK). It is only applied after the pickup-code replacement lands and B's legacy OTP flow is removed. Approval of this plan is the confirmation required by CLAUDE.md.
- Pickup-code RPCs (`dispatch_pickup_order`, `verify_pickup_code`, `record_pickup_code_failure`) take no tenant filter. B's server actions must resolve the tenant via `requireTenant()` and verify order ownership before calling; do not add these RPCs to `TENANT_RPCS` yet (that is P2).
- `create_order_with_items` (later waves) must take `restaurant_id` from the server-resolved tenant, **never from client payload**. This is a safety-core requirement, not a nice-to-have.
- Tracking base URL (wave 2) must be built from the tenant slug/path, not a global host.

**Legacy removal (requires the plan approval):** delete `src/components/owner/PickupOtpPanel.tsx`, its tests, `getOrderPickupOtp`/`verifyPickupOtpByOwner` and `awaiting_pickup_otp` usage, replaced by `pickupCode.ts` + `PickupCodePanel.tsx`. Search for dangling imports (`grep -r "PickupOtpPanel\|getOrderPickupOtp\|verifyPickupOtpByOwner\|awaiting_pickup_otp" src/`).

## Wave 2 — security/integration batch (`1f8bf31..85e9e30`)

**Content:** delivery handover code, signed tracking links, WhatsApp confirmation outbox, owner TOTP 2FA + auth throttling/password policy, webhook ledger lifecycle/replay, QA hardening (`1365309` minus clone/license files), new e2e specs (`3a28693` minus `clone-identity.spec.ts`), CI lockfile fix, `security.yml`, `vercel.json` (if not already included in wave 1), Next/eslint bump, `otpauth` + `@capacitor/splash-screen` deps.

**Migrations (6):** `20261101000001_webhook_event_status_lifecycle` (renumber to `20261121000000_...` so it sorts after wave 1 and before `20261122000000`), `20261122000000_raise_auto_reject_default`, `20261122000001_webhook_event_processed_note`, `20261122000002_create_order_items_snapshot_guard`, `20261127000001_delivery_handover_proof`, `20261127000002_auth_hardening`, `20261127000003_whatsapp_outbox`.

**Dependency order that must be preserved:** `20261122000002` → `20261127000001` → `20261127000003` (successive rewrites of `create_order_with_items`); `20261101000001` → `20261122000001` (status lifecycle before processed-note); pickup chain `...000004` → `...000005` → `20261112000100`.

**Adaptations required in wave 2:**
- `auth_hardening`: rekey `owner_totp` and `owner_recovery_codes` by **`restaurant_id`** (tenant), not singleton `id=1`; adjust `consume_totp_step` and recovery RPCs to take the tenant; include `restaurant_id` in `auth_throttle` keys to prevent cross-tenant lockouts. Admin login resolves the tenant from the `/<slug>/admin/login` path.
- `whatsapp_outbox`: schema is neutral; WhatsApp credentials/templates remain deployment-level for now (per-tenant credentials are later debt — record in the spec's traps/debt section).
- `delivery_handover_proof`: keep the sealed-secret helper; tenant scope comes from the order.
- Tracking links: `buildTrackingUrl` derives the URL from the request host + tenant slug (`/<slug>/t/<token>`), not `NEXT_PUBLIC_RESTO_APP_URL` alone.
- `vercel.json`: merge A's cron list with B's existing crons (`recover-refunds`, `reconcile-payments`, `complete-stuck-orders` + A's `returns-sla`, `reconcile-webhook-events`, `whatsapp-outbox`); region `bom1` only if B deploys to Vercel.

**Approval-gated files touched (per CLAUDE.md):** `src/app/api/webhook/razorpay/route.ts`, `src/lib/auth.ts`, `src/lib/jwtSecrets.ts`, `src/app/actions/authActions.ts`, `src/lib/razorpayCredentials.ts`, `src/app/actions/paymentSettingsActions.ts`, tenant/auth logic in `src/proxy.ts`. The plan's approval covers listing them; each merge must leave these reviewed and verified before commit.

## Conflict protocol (both-changed files)

| File | Resolution |
|---|---|
| `src/types/database.types.ts` | Never hand-merge. Apply the merged schema to a throwaway Supabase, run `supabase gen types typescript`, then confirm B's tenant tables/RPCs (`restaurants` slug/status, `restaurant_settings_v2`, tenant RPCs) are present. Add a `db:types` script while here (open repo-tooling issue). |
| `src/app/actions/adminActions.ts` | Start from B's tenant-gated version; port A's pickup-code close, batch combine, refund, cancellation, payment-status hunks; keep `requireTenant`/`tenantDb`; remove legacy OTP actions. |
| `src/lib/homeMenu.ts` | Keep `loadHomeMenuForTenant` + per-tenant cache; add A's `MENU_ITEM_PERF_COLUMNS` explicit column list. |
| `src/tests/unit/actions/adminActions.test.ts` | Merge B's tenant setup with A's behavior tests; update for removed OTP actions. |
| `src/tests/unit/lib/homeMenu.test.ts` | Update for tenant cache key + new columns. |
| `.env.example` | Union: keep `NEXT_PUBLIC_RESTO_ID`, `E2E_TENANT_SLUG`; add `AUTH_THROTTLE_SECRET`, `TOTP_ENCRYPTION_SECRET`, `PASSWORD_BREACH_CHECK`, `DELIVERY_CODE_SECRET`, `PICKUP_CODE_MAX_ATTEMPTS`, `PICKUP_CODE_LOCKOUT_SECONDS`, `WHATSAPP_*`, `NEXT_PUBLIC_RESTO_APP_URL`, `JWT_TRACKING_SECRET`; change `PICKUP_OTP_LENGTH` 6→4 only with the legacy flow removal. |
| `package.json` | Merge deps/scripts; keep B's `typecheck` and tenant-aware `verify:static`; add `test:watch`, `test:changed`, `test:progress`; add `otpauth`, `@capacitor/splash-screen`; move `@thesusheer/electron-printer` to `optionalDependencies`; bump `next`/`eslint-config-next` only after reading the bundled Next 16.4 docs in `node_modules/next/dist/docs/`. |
| `package-lock.json` | Do not apply A's diff. Merge `package.json`, then regenerate with `npm install` and verify `npm ci` works. |
| `scripts/apply_migrations.mjs` | Merge B's three SaaS entries + A's renumbered migrations; drop A's hardcoded `app_settings` coordinates. |
| `scripts/verify-scheduler.mjs` | Adapt to the merged `vercel.json` cron list. |
| `next.config.ts`, `scripts/check-static-gates.mjs` | Merge A's perf/check additions with B's `.planning` removal (B's edits are committed in Phase 0). |
| `scripts/check-clone-license.mjs`, `scripts/verify-clone-names.mjs` | Keep B's; ignore A. |
| `batch_todo.md`, `README.md`, `AGENTS.md` | Keep B's state (deleted / B's README); never resurrect A's. |

## Tenant gate handling

After each merge run `npm run verify:static`. Imported files that read `TENANT_TABLES` via `supabaseAdmin` will trip R1/R2. Resolve by adding **phase-labeled** `DEBT_ALLOWLIST` entries (e.g., `checkoutBootstrapActions.ts` → `P2 (offers surface)`, `orderSettings.ts` → `P2 (tenant settings)`), never by scoping tenant-core files. Do **not** extend `TENANT_TABLES`/`TENANT_RPCS` during this import — that is P2 work. The gate must be green before each wave commit.

## Verification

**Per wave, in order:**
1. `npm ci` (after lockfile regeneration) → `npm run lint` → `npm run typecheck`.
2. Unit suite (`npm test`) and the touched-area tests.
3. `npm run build`.
4. `npm run verify:static`.
5. Migrations: apply B's full chain + the wave's renumbered migrations to a **throwaway Supabase** using `scripts/apply_migrations.mjs`; then re-run against a DB already at B's HEAD schema to prove incremental application. Verify: pickup-code RPCs, `awaiting_pickup_otp` removal, cancellation-fee/auto-reject per-tenant reads, COD settlement, delivery-code and WhatsApp functions, TOTP tables keyed by tenant.
6. Integration tests with the throwaway DB (`npm run test:integration`), including the tenancy A-vs-B suite.
7. E2E smoke (6 specs / 15 tests, ~5 min). A's new e2e specs assume apex single-tenant URLs; run them under the seeded bridge tenant and adjust selectors/URLs to slug paths where they fail.
8. Manual spot checks: pickup-code flow, rider earnings/settlement, refund path, admin TOTP enrollment/login (wave 2), delivery handover (wave 2), tracking link redirect (wave 2), webhook replay idempotency (wave 2), WhatsApp outbox dry-run (wave 2).

**Acceptance:** all commands green, no new `any`, no tenant-core file modified, no clone/license file imported, `verify:static` green, migrations apply cleanly both fresh and incrementally.

## Risks and rollback

| Risk | Mitigation / rollback |
|---|---|
| Auth/webhook rewrites break payments | Razorpay test keys, webhook replay tests, verify before merging wave 2; revert the wave-2 merge commit if needed. |
| Tenant leakage from imported actions using `supabaseAdmin` | `verify:static` + A-vs-B tests; allowlist entries reviewed per file; tenant id always server-resolved. |
| Migration collision/order | Renumbering table above; test on throwaway DB both fresh and incremental; B's custom runner hides duplicate versions but the Supabase CLI does not — flag as a known repo-tooling issue. |
| Destructive status migration | Snapshot the throwaway DB first; approval of this plan covers the row move + CHECK shrink; apply last in wave 1. |
| Lockfile/Next upgrade drift | Regenerate lockfile, read bundled Next docs, `npm run build`; downgrade the bump if it breaks. |
| E2E specs assume apex | Run under bridge tenant; adjust URLs to `/<slug>/...`. |
| Merge mixes with docs reset | Phase 0 commit + dedicated branch; master only receives verified merges. |
| Graft leaks into remote | Replace refs are local and never pushed; check `git for-each-ref refs/replace` before any push; delete after both merges; document in the spec. |
| Rollback | Before commit: `git merge --abort`. After a bad wave commit: `git reset --hard <wave-1-merge>` (or the `pre-import-2026-11-30` tag to discard both waves) on `import/source-common` only. Master receives nothing until a wave is green. DB changes only on throwaway instances. |

## Execution checklist

- [ ] 0. Baseline verification on B; record results; create the local `pre-import-2026-11-30` tag.
- [ ] 1. Commit the docs reset on `master` (deletions + 14 edits + `.scratch/` + `docs/agents/`).
- [ ] 2. `git remote add source …`; `git fetch source main --tags`; verify `8cf7d80` and `1f8bf31` exist, A HEAD is still `85e9e30`, and its batch feature is still uncommitted.
- [ ] 3. `git replace --graft 5342114 8cf7d80`; confirm merge-base is `8cf7d80`; branch `import/source-common`.
- [ ] 4. Wave 1 merge `1f8bf31`; apply exclusion manifest; resolve the both-changed files; renumber + adapt wave-1 migrations; merge `apply_migrations.mjs`; update `DEBT_ALLOWLIST`; regenerate types + lockfile.
- [ ] 5. Run the full wave-1 verification gate; fix until green (`git merge --abort` if unrecoverable); commit the merge on `import/source-common`; merge to `master`.
- [ ] 6. Wave 2 merge `85e9e30`; same protocol; rekey TOTP per tenant; merge `vercel.json`; review approval-gated auth/webhook files; renumber `20261101000001` → `20261121000000`.
- [ ] 7. Run the full wave-2 verification gate; fix until green; commit; merge to `master`.
- [ ] 8. `git replace -d 5342114`; confirm no replace refs are pushed; keep `source` remote; document the import and future re-import procedure in `.scratch/multi-tenant-saas/spec.md`.
- [ ] 9. Update `.scratch/multi-tenant-saas/spec.md` §3 ("what already exists") and the current-phase note: common work imported through `85e9e30`; P2 resumes on the merged schema. Update `README.md` status.

## Out of scope

- Tenant conversion P2+ (order graph M4, TENANT_TABLES/RPCS expansion, remaining `DEBT_ALLOWLIST` conversions).
- Removing the clone/license layer from B (separate task; the import leaves B's copy untouched).
- A's uncommitted batch-dissolution feature (import later once committed in A).
- Production deployment, live DB migrations, or any change to a live Razorpay account.
