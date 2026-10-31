# Trial-Launch Readiness — Specification

Date: 2026-10-30
Status: Decided (owner answered the four open P-7 questions on 2026-10-30)
Source of truth for open work: `todo.md`
Repos state verified: working tree clean except `todo.md`; T-9 committed
(`a15bab2`); T-10 code batch committed (`a5a703d`, `52740f8`); no tag after
`v0.1.0` (2026-10-29).

## 1. Goal

Close the remaining trial-launch blockers in an order that protects money and
does not ship a dirty working tree to clones:

| Workstream | Tracker item | Type | Plan |
|---|---|---|---|
| A — Rider payout slabs | P-7 (supersedes P-2 fee half) | Code, money path | `docs/plans/2026-10-30-rider-payout-slabs-PLAN.md` |
| B — Release tag | T-10 remainder | Ops | `docs/plans/2026-10-30-trial-launch-ops-PLAN.md` |
| C — Key rotation | VC-1.1 | Security gate | same ops plan |
| D — Wildcard DNS | T-1 remainder | Ops | same ops plan |
| E — Owner alert decision | T-3 | Decision + docs | same ops plan |

## 2. Decisions (binding for this spec)

### 2.1 P-7 rider payout (owner, 2026-10-30)

1. **Rider payout only.** Customer delivery fee is unchanged in this phase
   (`calculateDeliveryFee` / `DELIVERY_FEE_SLABS` stay as-is). P-2 remains open
   for customer-fee slabs and business hours.
2. **Slabs:** distance ≤ 2 km → ₹30; > 2 km and ≤ 3.5 km → ₹40;
   > 3.5 km → `perKmRate × total distance`, rounded **up** to the next whole
   rupee.
3. **Defaults:** `upTo2Km = 30`, `upTo3_5Km = 40`, `perKmRate = 12`.
4. **Owner-editable** in Admin → Settings → Payout. All three values are whole
   rupees, 1–1000.
5. **Monotonic guard:** reject configs where `perKmRate × 3.5 < upTo3_5Km`
   (e.g. ₹40 slab with ₹11/km would pay ₹38.50 for a longer 3.51 km trip).
6. **Dead miles removed.** No ₹2/km. The slab pays the trip.
7. **Nightly bonus removed.** No ₹100/₹200 bonus, no bonus progress UI. The
   `rider_settlements.total_bonus` column stays for historical rows; new
   settlements write 0.
8. **Batch of 2:** each order keeps its own slab payout; settlements sum both
   (`orders.rider_earning` per stop). No trip-distance discount. The
   `ownerSaving` ₹-saving display is retired (always 0); batch recommendations
   remain as time/route advisories.

### 2.2 T-10 release tag

Tag `v0.2.0` after committing `todo.md` + this spec + the plans. `package.json`
version moves `0.1.0 → 0.2.0`. Rationale: feature batch since `v0.1.0`, and
`scripts/clone.mjs` copies the **working tree** (`scripts/clone.mjs:33-45`), so a
tag alone does not protect clones unless the tree is clean first.

### 2.3 VC-1.1 key rotation

Rotation is an operator action. Evidence log: `git show 7216990:todo.md`.
Implicated keys: `JWT_SECRET`, `SUPABASE_SECRET_KEY` / service role,
`CRON_SECRET`, `CENTRAL_SUPABASE_SERVICE_ROLE_KEY`, `RAZORPAY_KEY_SECRET`,
`RAZORPAY_WEBHOOK_SECRET`, `ADMIN_PASSWORD`, `SETUP_TOKEN`,
`E2E_VERIFICATION_SECRET`, `FCM_PRIVATE_KEY`. Git history currently tracks no
`.env` and no `onboarding/*.json` (`git ls-files` shows only `.env.example`), so
a purge is **conditional** on a positive history scan. A history rewrite is
destructive and requires explicit owner confirmation.

### 2.4 T-1 domain

`https://go4bite.com/<slug>/...` → `302` → `https://<slug>.go4bite.com/...`
with `Cache-Control: no-store`. Resolver already exists
(`redirect-app/lib/resolveRedirect.ts`). Remaining: deploy the redirect app,
wildcard DNS + TLS, per-clone subdomain. Slug is immutable after QR printing.

### 2.5 T-3 owner alert

Recommended: **require Electron for trials**. The bell already works in
Electron (`electron/main.js:262-270`, `admin/layout.tsx:219-265`); web push
exists only for riders (`src/lib/riderPush.ts`, `public/sw.js`). Web push/email
for owners is a separate feature, not a launch blocker.

## 3. Workstream A — P-7 payout slabs

### A1. Current behavior (verified)

- `calculateRiderEarning(distanceKm) = calculateDeliveryFee(distanceKm) +
  ceil(distanceKm) × ₹2` — `src/lib/pricing.ts:37-41`.
- Customer fee and rider pay share `calculateDeliveryFee`; the same function is
  used by `CheckoutForm`, `quoteDeliveryFee`, and `computeOrderPricing`
  (`src/components/CheckoutForm.tsx:335`, `src/app/actions/distanceActions.ts:266`,
  `src/app/actions/orderActions.ts:309`).
- Earnings are persisted on `orders.rider_earning` at accept
  (`src/app/actions/riderActions.server.ts:304-314`) and summed by settlement
  (`src/app/actions/settlementActions.ts:58-70`, `:168`).
- Bonus is computed in settlement, week payouts, reports, rider stats, and
  rider UI (`settlementActions.ts:191-194`, `ownerActions.ts:1823-1833`,
  `reportActions.ts:124-131`, `riderActions.server.ts:1008-1027`).
- Batch pricing adds trip dead miles and derives `ownerSaving` from the old
  formula (`src/lib/batchPricing.ts:15-22`, `src/lib/batch.ts:148-160`).

### A2. Required behavior

Single pure function:

```ts
calculateRiderPayout(distanceKm, config): number
// <= 2      -> config.upTo2Km
// <= 3.5    -> config.upTo3_5Km
// > 3.5     -> ceil(config.perKmRate * distanceKm - 1e-9)
```

- Invalid distance (NaN, ±Infinity, negative, non-number) → `RangeError`.
- Config read at runtime from `app_settings` (`id='global'`), fallback to
  defaults on read failure or invalid stored values (log a warning).
- Earnings are frozen at accept time. Later rate edits do not rewrite already
  accepted orders.
- Settlement recompute (only when `rider_earning` is NULL) uses the **current**
  config; orders with both NULL earning and NULL distance still block the
  settlement.

### A3. Settings contract

`app_settings` new columns (typed, not JSON):

| Column | Type | Default | Constraint |
|---|---|---|---|
| `rider_pay_up_to_2_km` | `NUMERIC(10,2) NOT NULL` | 30 | > 0 |
| `rider_pay_up_to_3_5_km` | `NUMERIC(10,2) NOT NULL` | 40 | > 0 |
| `rider_pay_per_km` | `NUMERIC(10,2) NOT NULL` | 12 | > 0 and `per_km × 3.5 >= up_to_3_5` |

Table CHECK name: `chk_app_settings_rider_payout`.

Server action contract (`updateAppSettings`): if any payout field is present,
all three must be present and valid together; otherwise reject. Validation is
manual (repo style), not zod.

### A4. Acceptance criteria

- **AC-A1** `calculateRiderPayout` returns 30 / 40 / 43 / 60 / 2520 for
  2.0 / 2.5 / 3.51 / 5 / 210 km with defaults.
- **AC-A2** A 3.51 km trip never pays less than a 3.5 km trip for any stored
  config (DB constraint + action validation).
- **AC-A3** Owner can edit all three values in Admin → Settings → Payout; a
  reload shows the saved values; saving an invalid combination shows a field
  error and writes nothing.
- **AC-A4** Accepting an order persists `rider_earning` from the configured
  payout, not from the customer delivery fee.
- **AC-A5** Settlement total = sum of stored `rider_earning` + cancellation
  return legs + return-leg earnings, with `total_bonus = 0`.
- **AC-A6** No bonus appears in settlement, week payouts, reports, rider stats,
  earnings history, terminal, or earnings view.
- **AC-A7** A stage-3 cancellation / return leg stores the configured payout as
  `return_leg_earning`.
- **AC-A8** Batch of 2 stores each stop's payout; trip earning equals their sum;
  no dead-mile term and no ₹-saving claim in owner UI.
- **AC-A9** Customer-facing delivery fee is byte-for-byte unchanged for the same
  distance (covered by existing `pricing.test.ts` cases, which stay).
- **AC-A10** `markOrderAsDeliveredRider` never invents ₹41; missing earning and
  missing distance is a hard error.
- **AC-A11** `npm run lint`, targeted Vitest files, and `npm run build` pass.

### A5. Non-goals

- Customer delivery fee slabs / business hours (P-2).
- Payout approval workflow, per-rider overrides, multi-tenant config.
- Web push for owners (T-3 option B).
- Rewriting historical `rider_settlements` rows.

## 4. Workstream B — T-10 release tag

Acceptance:

- **AC-B1** `git status --short` is empty before tagging.
- **AC-B2** `package.json` version is `0.2.0`.
- **AC-B3** `git tag -a v0.2.0 -m "Trial launch: ..."` exists and points at the
  commit containing the spec/plans.
- **AC-B4** A fresh clone via `npm run clone` contains the committed state
  (verifiable by `git status` inside the clone or checksum of a sentinel file).

## 5. Workstream C — VC-1.1 key rotation

Acceptance:

- **AC-C1** A read-only history scan for the implicated key values/patterns is
  recorded with its output.
- **AC-C2** Every implicated key is rotated in its provider (Supabase,
  Razorpay, Vercel/env, FCM) and the app boots + a COD order succeeds.
- **AC-C3** Old `admin_session` / rider JWT cookies return 401 after rotation.
- **AC-C4** If the scan finds live secrets in history, a purge is proposed with
  the exact command and **only executed after explicit owner confirmation**.
- **AC-C5** `npm run verify:build-secrets` passes on a fresh build.

## 6. Workstream D — T-1 wildcard DNS

Acceptance:

- **AC-D1** `https://go4bite.com/<known-slug>/track/<id>?phone=...` returns 302
  to `https://<known-slug>.go4bite.com/track/<id>?phone=...` with
  `Cache-Control: no-store`.
- **AC-D2** Reserved and invalid slugs return 404 (existing unit tests).
- **AC-D3** `https://<known-slug>.go4bite.com` presents a valid certificate and
  serves the clone.
- **AC-D4** Adding a new clone requires only a DNS/Vercel subdomain step; no
  code change.

## 7. Workstream E — T-3 owner alert

Acceptance:

- **AC-E1** A written decision exists in `docs/DEPLOY-CHECKLIST.md`.
- **AC-E2** If Electron is required: the checklist says so and the admin UI
  states the alert only fires with the desktop app open.
- **AC-E3** If web push is chosen instead: a separate spec exists; it is not
  smuggled into this sprint.

## 8. Global constraints

- No hardcoded restaurant values; settings and env only.
- TypeScript strict, no `any`.
- Server actions return `{ success, data?, error? }`; async paths in try/catch.
- Money is whole rupees in storage for these fields; rounding is `Math.ceil`.
- Do not edit `supabase/migrations/` that have already shipped; add a new
  timestamped migration.
- Do not delete/move files without explicit owner confirmation.
- Verification tiers from `AGENTS.md`: targeted tests per task; Tier 3 before
  the release tag.

## 9. Risks and open items

1. **Slab cliffs are intentional.** ₹30 → ₹40 at 2 km, ₹40 → `ceil(rate × km)`
   at 3.5 km. The DB constraint only prevents a downward cliff at 3.5 km.
2. **Re-settling a pre-change week claws back bonus.** `total_amount` is
   recomputed without bonus. Pre-launch data only; accepted. Do not re-settle
   old local weeks without checking.
3. **Config changes are not retroactive.** Stored `rider_earning` wins at
   settlement. Owners changing rates mid-week see no change for delivered
   orders. This is deliberate (contract at accept).
4. **T-3 remains a decision.** If the owner picks web push, that is a new
   workstream, not a task in these plans.
5. **Key rotation invalidates all sessions.** Expected; riders/owner re-login.
6. **History purge is destructive.** Conditional and owner-gated.
