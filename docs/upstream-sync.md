# Upstream sync ledger

**Created:** 2026-12-09  
**Purpose:** track every change from the single-tenant source repo (`source` → `E:\desktop\go4bite\go4bite-code`) and decide, per commit, whether it is ported into the multi-tenant fork, adapted, deferred, or rejected.  
**Source remote:** `source` (`E:\desktop\go4bite\go4bite-code`). History is already linked by merge commits `b0fbd99` / `b5b7dce`; this ledger replaces the retired import automation.

## Baseline

| Field | Value |
|---|---|
| Sync base (last imported) | `85e9e30` — 2026-11-27; imported into the fork before this sync |
| Sync target | `951e8f8` — `fix(payouts): deduct carried debt and unapplied penalties from previews (#66)` |
| Fork branch | `master` |
| Drift | 56 commits, 1852 files (1615 under `.agents/skills`), 5 migrations, ~200 code files |
| Dependencies | `package.json` unchanged upstream — no dependency work |
| Working branch | `sync/upstream-2026-12-09` (created from `master`) |
| Ported through | Wave 1 + 1b committed in `f3df7c3`; ledger target `951e8f8` |

## Rules

1. **Port intent, not diffs.** A source commit is evidence. Copy a file verbatim only when it has no tenant, data-access, routing, or settings assumptions.
2. **Tenancy invariants win.** Path tenant, `tenantDb`, per-tenant settings. No `NEXT_PUBLIC_RESTO_ID`, no `restaurant_settings` id=1, no single-row `restaurant_profile`, no root-relative navigation.
3. **ADRs win.** Where upstream money/lifecycle behavior differs from ADR-0002/0003/0004/0009, adapt upstream to the ADR — never the reverse.
4. **No merges, no blanket cherry-picks.** A merge drags single-tenant assumptions into ~200 tenant-scoped files. Cherry-pick only commits whose `--stat` touches docs, CI, or pure UI **and** whose imports pass a tenant-assumption scan.
5. **Migrations are reviewed and renumbered** after the fork's latest (`20261128000001`). Additive only, restaurant-neutral, no clone seeds.
6. **Every ported feature leaves an A-vs-B test.** No cross-tenant read/write, no provider call for the wrong tenant.
7. **One wave = one branch = one verification run = one ledger update.**
8. **Approval-required files stay gated:** `src/lib/razorpay.ts`, `src/lib/razorpayCredentials.ts`, `src/app/api/webhook/razorpay/**`, `src/app/actions/paymentSettingsActions.ts`, `src/lib/auth.ts`, `src/lib/jwtSecrets.ts`, `src/app/actions/authActions.ts`, `src/lib/supabaseAdmin.ts`, tenant/auth logic in `src/proxy.ts`.

## Hard excludes — what we do not want

This is the explicit "do not port" list. If a source commit contains any of this, the commit is rejected or adapted; it is never copied in.

**Repository mechanics**
- Do **not** merge `source/main` into the fork, and do **not** run a blanket cherry-pick of the range. Port per commit, per file.
- Do **not** import upstream Git history changes, grafts, or replacement refs. The existing link commits stay as they are.
- Do **not** resurrect the retired source-import automation or auto-apply workflow.
- Do **not** import `.agents/skills`, upstream `.claude/` scaffolding, or the upstream Claude-agent CI workflows. 1615 files with their own skill semantics; decide separately, never inside a code wave.

**Single-tenant assumptions**
- Do **not** port `NEXT_PUBLIC_RESTO_ID` tenant resolution, deployment-level branding, or any env-as-tenant path.
- Do **not** port `restaurant_settings` id=1 reads or `restaurant_profile` as a single global row. Tenant settings live in `restaurant_settings_v2` keyed by `restaurant_id`.
- Do **not** port clone scripts, per-clone seeds, clone config, or `docs/clone-config.sql` values.
- Do **not** port root-relative navigation/redirects. In-app paths go through `tenantPath()`.
- Do **not** port queries that read or write tenant tables without `tenantDb` or a tenant-asserted RPC.

**Money and lifecycle conflict with our ADRs**
- Do **not** copy upstream `refundAmount` stage logic. Upstream deducts the gateway fee at stages 1–3 with no attribution; ours deducts at 0–3 **only for `cancelled_by = customer`** and never for owner/admin/auto/UTF.
- Do **not** reintroduce an owner cancel after Accept. The owner's only bell action is Reject; the post-Accept exit is audited Unable-to-Fulfil. Upstream's post-Accept cancel paths are rejected.
- Do **not** copy upstream stage 2/3 settlement or GST retention rules before S2 reconciles them with ADR-0003 and the food-GST decision.
- Do **not** port rider penalties, debt carry-forward, return handback, or batch dissolution before S2. Their schemas are not tenant-ready.
- Do **not** port the cancellation fee as a flat env value or default 0. Ours is tenant policy (flat/percentage, default 40% on food ex-GST).
- Do **not** port any auto-cancel that anchors on `created_at` alone for online orders or charges the customer a fee.

**Features that need redesign, not porting**
- Do **not** port WhatsApp order recovery as-is: `recovery_otps` has no tenant column and a global phone key can cross tenants. It is a feature slice, not a sync.
- Do **not** port `order_friendly_id` until `restaurant_profile`/prefix settings are tenant-keyed.
- Do **not** port E2E specs that assume root routes, a single deployment tenant, or live env secrets. Unit tests travel with the code; E2E is rewritten in the owning slice.

**Data and safety**
- Do **not** apply an upstream migration without reviewing it, renumbering it after `20261128000001`, and confirming it is additive and restaurant-neutral.
- Do **not** drop or rename columns, touch existing data, or ship a destructive migration.
- Do **not** probe a live deployment; localhost + throwaway Supabase + Razorpay test keys only.
- Do **not** edit approval-required files without explicit approval.
- Do **not** advance the sync base while any commit in the range is still `todo`.

Product-level non-goals (marketplace, cross-tenant cart, platform-held money, Petpooja in v1, free delivery, batching >2) live in `spec-v2.md` §1/§3 and apply on top of this list.

## Buckets

| Bucket | Meaning |
|---|---|
| **A** | Drop-in common: presentational components, assets, pure helpers, their tests, docs |
| **B** | Adapter: common feature but server/data code — hand-port onto `tenantDb` and path tenant |
| **C** | Reject: single-tenant assumptions, clone scripts, old CI/agent scaffolding, root-relative E2E |
| **D** | ADR conflict: cancellation, refunds, returns, settlements, penalties, rider money — source is reference only |

## Commit ledger

Status values: `todo` (Wave 1), `deferred` (later wave/slice), `optional`, `rejected`. Update this table as each commit lands.

| # | Commit | Subject | Bucket | Wave | Status | Notes |
|---|---|---|---|---|---|---|
| 01 | `548139d` | docs: drop Docker Desktop requirement | A | later | rejected | fork has no `CLONE-ONBOARDING`/`DEPLOY-CHECKLIST`; local Supabase flow differs |
| 02 | `c69027d` | fix(batch): dissolve batches on cancel | D | 2 | deferred | S2; `dissolve_batch` needs tenant assertion |
| 03 | `6874c0c` | feat(db): recovery_otps migration + OTP RPCs | D | 3 | deferred | needs `restaurant_id`; global phone key leaks cross-tenant |
| 04 | `2da4f54` | chore(db): register recovery types | D | 3 | deferred | follows 03 |
| 05 | `e1e9ee5` | feat(recovery): OTP crypto + config | B | 3 | deferred | feature slice, not sync |
| 06 | `0888eb8` | feat(whatsapp): OTP template sender | B | 3 | deferred | tenant WhatsApp credentials |
| 07 | `db1bc25` | feat(auth): session ttl/iat | B | 3 | deferred | auth approval required |
| 08 | `609006a` | feat(recovery): requestRecoveryOtp | B | 3 | deferred | tenant-bound recovery design first |
| 09 | `4f05152` | feat(recovery): verifyRecoveryOtp | B | 3 | deferred | same |
| 10 | `99074d8` | feat(recovery): TrackRecoveryForm UI | B | 3 | deferred | same |
| 11 | `71df6f2` | fix(track): empty-state recovery fallback | B | 3 | deferred | same |
| 12 | `2216071` | chore(recovery): static gates | B | 3 | deferred | same |
| 13 | `5a15e4a` | test(recovery): real-DB suite | B | 3 | deferred | same |
| 14 | `7ed94ee` | docs: recovery env/rollout | A | 3 | deferred | follows feature |
| 15 | `0a451ef` | fix(recovery): review findings | B | 3 | deferred | same |
| 16 | `2f07dc2` | test: raise suite timeout | A | — | **ported** — `f3df7c3` | `vc-2.6` suite timeout 15 s |
| 17 | `ce110cd` | docs: recovery plan, supersede SEC-1b | C | — | rejected | superseded planning artifact |
| 18 | `2434278` | chore: remove agent scaffolding | C | — | rejected | fork already retired its own |
| 19 | `8d7322c` | fix(admin): dark calendar icon | A | 1 | **ported** — `f3df7c3` | `scheme-light` on offer time inputs |
| 20 | `6a9117f` | fix(admin): classify cancelled orders by refund obligation | B | 1 | deferred | S1 ticket 06 cancelled-queue UI |
| 21 | `5053708` | ci: Claude agent workflow | C | — | rejected | fork retired import automation; decide separately |
| 22 | `3d348a2` | ci: quote custom headers | C | — | rejected | same |
| 23 | `94d0903` | ci: per-criterion evidence | C | — | rejected | same |
| 24 | `5434940` | ci: per-issue concurrency lock | C | — | rejected | same |
| 25 | `27b3cd1` | ci: DeepSeek model pin | C | — | rejected | same |
| 26 | `dd1af01` | ci: opus alias pin | C | — | rejected | same |
| 27 | `6f4d600` | docs: ADR-0001 tracker freeze | A | later | deferred | renumber to 0012+; our 0001 is taken |
| 28 | `a04b43c` | feat(rider): slim Deliver tap | B | 2 | deferred | S2 rider UI |
| 29 | `4d79558` | feat(rider): heartbeat uploads | B | 2 | deferred | tenant rider auth |
| 30 | `3ba10bf` | fix(rider): single auth verification | B | 2 | deferred | auth approval required |
| 31 | `c46fb0f` | fix(tracker): reconnect state | A | 1 | **ported** — `f3df7c3` | seq guard + visible reconnect + backoff retry |
| 32 | `be440ff` | feat(tracker): recalibrating state | B | 1 | **ported** — `f3df7c3` | 90 s fix-age overlay; uses existing poll payload |
| 33 | `d53bef7` | ci: additive migration policy | C | — | rejected | fork CI differs |
| 34 | `6f27e9a` | docs: ADR-0002 penalty accounting | D | 2 | deferred | renumber; reconcile with settlement ADRs |
| 35 | `fa270ca` | feat(checkout): saved address default | B | post-S1 | deferred | per-tenant customer addresses |
| 36 | `aac2fdb` | fix(tracker): contrast floor | A | 1 | **ported** — `f3df7c3` | `trackerTextStyles.ts` + WCAG guard test |
| 37 | `f5773f9` | feat(settlement): penalty carry-forward | D | 2 | deferred | S2 |
| 38 | `511c5cf` | fix(owner): demote disabled Delivered | A | 2 | **ported** — `f3df7c3` | rider card: Override primary, Delivered demoted |
| 39 | `d62d5e1` | fix(rider): outstanding debt surfaces | D | 2 | deferred | S2 |
| 40 | `b2a6180` | feat(checkout): map picker | B | post-S1 | deferred | checkout tenancy first |
| 41 | `a0ea26b` | test(menu): is_veg seam | A | — | rejected | no fork `is_veg` seam to test |
| 42 | `bdf142a` | fix(e2e): cart read settle | C | — | rejected | root-relative E2E assumptions |
| 43 | `12e1412` | feat(owner): penalty-only weeks | D | 2 | deferred | S2 |
| 44 | `1cbe84e` | fix(refunds): gateway fee stages 1-3 | D | 1 | **ported** — `f3df7c3` | adapted: `cancelled_by` + stage 0; owner/admin/auto never charged |
| 45 | `75015e7` | fix(cancelled-orders): stage-3 net entitlement | D | 2 | deferred | S2 |
| 46 | `80c83ca` | feat(order): daily friendly number | D | later | deferred | blocked on single-row `restaurant_profile.order_prefix` |
| 47 | `1833d95` | fix(order-codes): 4 digits | A | 1 | **ported** — `f3df7c3` | 4-digit current + 6-digit legacy verification |
| 48 | `8930c3b` | docs: engineering skills, design docs | A | — | rejected | bundled with `.agents/skills` (Hard exclude); re-derive docs separately if wanted |
| 49 | `57e4dfd` | feat(owner): release after free-cancel window | A | 1 | **ported** — `f3df7c3` | `releaseWindow.ts`, accept gate, bell/list filter, tracker anchor |
| 50 | `8dcfe01` | feat(refunds): food GST, ride fee, cancel preview | D | 1 + 2 | partial | gateway attribution landed; stage 2/3 GST math and sheet UI deferred |
| 51 | `0dafdf0` | feat(returns): stage-3 start, handback OTP | D | 2 | deferred | S2 |
| 52 | `7fd2b30` | feat(rider): lock on penalty/overdue return | D | 2 | deferred | S2 |
| 53 | `759ee70` | feat(track): layouts + itemised cancel sheet | B | 1 | deferred | large layout overhaul; S1 ticket 06 owns itemisation |
| 54 | `8698009` | fix(track): E2E compatibility | B | 1 | deferred | E2E assumptions rejected; copy fixes ride with 53 |
| 55 | `5f1f1e7` | perf(owner): column projection + cursor | A | 1 | **ported** — `f3df7c3` | `ownerOrderColumns.ts`, `updated_at` cursor, merge; tenant filters kept |
| 56 | `951e8f8` | fix(payouts): carried debt in previews | D | 2 | deferred | S2 |

## Wave 1 tickets

| Ticket | Scope | Source | Status |
|---|---|---|---|
| `01-baseline-ledger` | branch, ledger, classification matrix, baseline | — | done |
| `02-orders-paid-at-migration` | `orders.paid_at` + all writers | `20261206000002`, `orderActions`, `webhookHandlers`, `reconcile-payments` | done |
| `03-release-window-lib` | pure release-window helper + tests | `57e4dfd` | done |
| `04-release-window-wiring` | owner bell, accept gate, order list, tracker countdown | `57e4dfd` | done |
| `05-gateway-attribution` | `cancelled_by`-aware gateway deduction in refunds | `1cbe84e` | done |
| `06-cancel-preview-ui` | itemised cancel sheet / cancelled queue | `759ee70`, `8dcfe01` (UI only) | deferred → S1 ticket 06 |
| `07-four-digit-codes` | pickup + handover codes | `1833d95` | done |
| `08-owner-column-projection` | owner query projection helper | `5f1f1e7` | done |
| `09-wave1-verification` | gates, A-vs-B, ledger close | — | done |

## Wave 1 result (2026-12-09)

Ported on `sync/upstream-2026-12-09` and committed in `f3df7c3`.

| Area | Files |
|---|---|
| `orders.paid_at` | `supabase/migrations/20261209000001_orders_paid_at.sql`, `scripts/apply_migrations.mjs`, `src/types/database.types.ts` |
| Release window | `src/lib/releaseWindow.ts`, `src/tests/unit/lib/releaseWindow.test.ts`, `src/lib/cancellation.ts` |
| Owner path | `src/app/actions/ownerActions.ts` (Accept gate, tenant-scoped reads, bell filter) |
| Paid-at writers | `src/app/actions/orderActions.ts`, `src/lib/webhookHandlers.ts`, `src/app/api/cron/reconcile-payments/route.ts` |
| Gateway attribution | `src/lib/refundAmount.ts`, `src/lib/refundExecution.ts`, `src/lib/refundRecovery.ts`, `src/lib/webhookHandlers.ts` |
| Tracker anchor | `src/app/actions/trackActions.ts`, `src/components/OrderTracker.tsx`, `src/app/track/order/[id]/page.tsx` |
| 4-digit codes | `src/lib/pickupCode.ts`, `src/lib/deliveryCode.ts`, `src/app/actions/riderActions.server.ts`, `src/components/rider/DeliveryConfirmationModal.tsx`, `src/components/rider/PickupCodeDisplay.tsx` |
| Tests | 16 unit files updated/added (release window, cancellation, refund math, owner accept, lifecycle, push, codes, modal) |

Verification run: `npm run typecheck` clean; `npx eslint` on every touched file clean; `npm run verify:static` all gates passed; `npm run build` exit 0; node unit suite 240 files / 2488 tests green. Whole-repo `npm run lint` is red only because the nested `.claude/worktrees/orktree` copy is picked up — pre-existing, not this change.

### Wave 1b — remaining syncable UI fixes

Ported after Wave 1 closed, same branch and tree:

| Source | Change | Files |
|---|---|---|
| `aac2fdb` (#19) | WCAG AA contrast floor for tracker copy | `src/lib/trackerTextStyles.ts`, `OrderTracker.tsx`, track pages, `RecentOrdersList.tsx`, `trackerContrast.test.tsx` |
| `c46fb0f` (#6) | visible reconnect + seq guard + 2/4/8 s backoff | `src/app/track/order/[id]/page.tsx`, `track-order-reconnect.test.tsx` |
| `be440ff` (#11) | recalibrating overlay after 90 s stale fix | `OrderTracker.tsx`, `OrderTracker.recalibrating.test.tsx` |
| `511c5cf` (#18) | Override primary / Delivered demoted on rider cards | `OrderCard.tsx`, `OrderCard.test.tsx` |
| `8d7322c` (#19) | dark calendar icon on offer time inputs | `OfferManager.tsx` |
| `2f07dc2` | `vc-2.6` suite timeout | `vc-2.6-cookie-hardening.test.ts` |
| `5f1f1e7` (#46) | owner column projection + `updated_at` cursor merge | `ownerOrderColumns.ts`, `ownerActions.ts`, `admin/orders/page.tsx`, `OwnerDashboardClient.tsx`, `types/orders.ts`, 2 tests |

Gates re-run after 1b: typecheck clean, touched-file lint clean, `verify:static` passed, `build` exit 0, node suite 240/2488, jsdom tracker + owner suites 35 files / 182 tests.

Not ported, with reasons recorded in the ledger: `759ee70`/`8698009` (tracking layout overhaul; itemised cancel sheet needs stage 2/3 GST and ride-fee math owned by S1 ticket 06), `6a9117f` (cancelled-queue refund classification — S1 ticket 06), `6f4d600`/`6f27e9a` (upstream ADRs renumber only when the owning slice adopts them), recovery OTP stack (needs tenant-keyed OTP design), S2 settlement/returns/penalty commits.


## Migration intake

| Source migration | Fork destination | Wave | Decision |
|---|---|---|---|
| `20261206000002_orders_paid_at.sql` | `20261209000001_orders_paid_at.sql` | 1 | take as-is |
| `20261206000001_order_friendly_id.sql` | — | later | blocked on tenantized `restaurant_profile` |
| `20261206000000_penalty_carry_forward.sql` | `20261209...` | 2 | adapt rider/settlement tenancy |
| `20261130000000_dissolve_batch.sql` | `20261209...` | 2 | take function + tenant assertion |
| `20261202000000_recovery_otps.sql` | — | 3 | redesign with `restaurant_id` |

## Known reconciliations

- **`releaseWindow.ts`** — upstream matches ADR exactly: `paid_at` online, `created_at` COD, inclusive boundary. Port as-is; pass the fork's `CANCEL_FREE_WINDOW_SECONDS`.
- **`refundAmount.ts`** — upstream deducts `payment.fee` at stages 1–3 only and has no `cancelled_by`. ADR-0002: the customer bears the gateway fee at stages 0–3; owner/admin/auto cancels never charge the customer. Add `cancelledBy` and thread it through `refundExecution`, `refundRecovery`, and the Razorpay webhook handlers. Do not copy the stage set.
- **`cancellation.ts`** — upstream already carries `paidAt`; add the same anchor to the fork's resolver, but keep the fork's ADR math (percentage fee, stage 3 delivery retention) until S2 reconciles stage 2/3.
- **`order_friendly_id`** — depends on `restaurant_profile.order_prefix`, a single-row table in the fork. Defer until settings/profile are tenant-keyed.
- **`recovery_otps`** — no tenant column. Defer; design must bind OTPs to tenant + phone (or to an order id).
- **ADRs** — upstream ADR-0001/0002 collide with our 0001–0011. Renumber to 0012+ when adopted.
- **`.agents/skills`** — 1615 files, out of scope for code waves. Decide separately; importing it changes agent discovery and swamps diffs.
- **E2E** — upstream specs assume root routes and deployment env. Port unit tests with the code; rewrite E2E only inside the slice that owns the surface.

## Verification per wave

```
npm run lint
npm run typecheck
npx vitest run <touched files>
npm run build
npm run verify:static
```

Add an A-vs-B test for every ported feature. Never probe a live deployment; localhost + throwaway Supabase + Razorpay test keys only.

## Update protocol

- After each wave: update the ticket row statuses, then the commit ledger.
- `ported_through` advances only when **every** commit in `base..target` has a terminal status (`ported`, `rejected`, or `deferred` with a named wave/slice).
- A ported commit records the fork commit in its ledger row. A rejected commit records the reason. A deferred commit records the slice that owns it.
- If Wave 1 grows beyond roughly three days, stop porting and finish S1 from `slice-01-order-cancellation.md`. The sync is leverage, not a gate.
