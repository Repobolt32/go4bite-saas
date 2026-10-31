# Trial-Polish Batch — Specification

Date: 2026-10-31
Status: Draft for owner review
Source of truth for open work: `todo.md` (branch `feature/rider-payout-slabs`, `67628c5`)
Builds on: `docs/specs/2026-10-30-trial-launch-readiness-SPEC.md` (P-7 shipped; T-1/T-3/VC-1.x remain)

## 1. Goal

Close the remaining **trial-polish** items (todo P0/P1) that are code-shippable now, without
touching the money/identity invariants that P-7, VC-2.4 and VC-5.2 established:

| Workstream | Tracker item | Type | Outcome |
|---|---|---|---|
| A — Owner alert decision | T-3 | Docs + UI copy | Electron-only decision recorded, admin UI states the constraint |
| B — Editable customer fees + hours | P-2 | Code, pricing path | Owner edits delivery fee slabs and opening hours; server stays authoritative |
| C — Owner delivery override | P-8 | Code, dispatch path | Audited bypass so a rider stuck at the door is not blocked by stale GPS |
| D — Rider-shows-OTP handover | P-9 | Code, dispatch path | Rider displays the pickup code; owner verifies it |
| E — Customer WhatsApp/SMS | P-5 | **Deferred** | No new messaging dependency during trials |

## 2. Decisions (binding)

1. **T-3:** trials require the Resto desktop app (Electron) for owner order alerts. Browser-only
   admins keep the dashboard tab open. Owner web push / email is a separate future spec.
2. **P-5:** deferred. The success page remains the only confirmation. No WhatsApp/SMS/email
   provider is added in this batch.
3. **P-2:** make the **current** customer fee values owner-editable (slabs `30 / 35 / 45`,
   after-5-km `15 + ceil(km) × 7`). Do not re-price, do not couple to rider payout. Opening
   hours become owner-editable through the same Settings surface. Env values remain the
   fallback defaults for clones that never save settings.
4. **P-8:** owner override is a **delivery-completion** bypass only. Pickup proof
   (`pickup_otp_verified_at`) is still mandatory; the 200 m GPS arrival check is the only gate
   that is bypassed, and every use is audited (`delivery_override_at/by/reason`).
5. **P-9:** flip the handover direction. Rider sees the code, owner enters it. The sealed
   encrypted copy already in `order_pickup_otps.otp_code_enc` makes this possible without a
   migration. The DB keeps only the keyed hash + sealed copy; no plaintext at rest.

## 3. Current behaviour (verified 2026-10-31, `67628c5`)

- **Fees:** `src/lib/pricing.ts:16-31` — `DELIVERY_FEE_SLABS` from `envInt` (defaults 30/35/45),
  `AFTER_5KM_BASE=15`, `AFTER_5KM_PER_KM=7`; `calculateDeliveryFee(distanceKm)` is a pure
  module-level function. Callers: `CheckoutForm.tsx:18,335,343,461,549,659,696,1098` (client),
  `distanceActions.ts:251-266` (`quoteDeliveryFee`), `orderActions.ts:311` (`computeOrderPricing`).
- **Hours:** `restaurant_settings.open_time`/`close_time` are `TIME` columns
  (`20260920000002_...sql`), read by `computeOrderPricing` (`orderActions.ts:178,247`) via
  `isWithinOperatingHours` (`src/lib/validation.ts:95-116`). No update action or UI exists.
- **Owner delivery:** `markDeliveredByOwner` (`ownerActions.ts:377-422`) refuses any order with
  `rider_id !== null` (`RIDER_SETTLES`, `:391-403`). Rider delivery requires
  `pickup_otp_verified_at` and ≤ 200 m GPS (`riderActions.server.ts:760-809`), then calls
  `deliver_order` (`20261030000001_deliver_order_credits_earning.sql:12-48`), which itself
  re-requires `pickup_otp_verified_at`.
- **Pickup OTP:** arrival issues a code (`issuePickupOtpForOrder`, hash + sealed copy); rider
  verifies via `verifyPickupOtp` (`riderActions.server.ts:623-720`; per-order + per-rider
  `rateLimit(10/min)`, attempts/lockout, expiry refresh); owner only reads it via
  `getOrderPickupOtp` (`ownerActions.ts:1822-1855`). UI: owner `PickupOtpPanel.tsx:15-64`
  shows the code; rider `TerminalView.tsx:64-120,282-284` (`OtpEntry`) types it.
- **Alerts:** `BellNotification.tsx:37-58` requires an open tab; Electron path exists at
  `admin/layout.tsx:219-265`; rider push only (`pushSubscriptionActions.ts`).

## 4. Workstream A — T-3 owner alert (docs + copy)

**Files:** `src/components/admin/OrderSettingsForm.tsx`, `docs/DEPLOY-CHECKLIST.md`.

Required copy after the existing description, character-for-character:

> Order alerts only fire while this dashboard is open or the Resto desktop app is running.
> Trials use the desktop app so the bell still rings with the tab closed.

`docs/DEPLOY-CHECKLIST.md` gets a decision section:

```markdown
### Owner order alerts (2026-10-31)

- Decision: trials require the Resto desktop app (Electron) for order alerts.
- Browser-only admins must keep the dashboard tab open; the bell polls every 15 s.
- Web push / email for owners is deferred to a separate spec (rider push exists,
  owner push does not).
```

**Acceptance**

- **AC-A1** `/admin/settings?tab=orders` renders the exact sentence; no text promises owner
  browser push/email.
- **AC-A2** The checklist section exists with the decision.
- **AC-A3** `npm run lint` passes.

## 5. Workstream B — P-2 editable customer fees + hours

### B1. Data contract (new migration, restaurant-neutral)

`app_settings` new typed columns (mirror the P-7 pattern):

| Column | Type | Default | Constraint |
|---|---|---|---|
| `delivery_fee_upto_2_km` | `NUMERIC(10,2) NOT NULL` | 30 | > 0 |
| `delivery_fee_upto_3_km` | `NUMERIC(10,2) NOT NULL` | 35 | > 0 |
| `delivery_fee_upto_5_km` | `NUMERIC(10,2) NOT NULL` | 45 | > 0 |
| `delivery_fee_after_5_base` | `NUMERIC(10,2) NOT NULL` | 15 | >= 0 |
| `delivery_fee_after_5_per_km` | `NUMERIC(10,2) NOT NULL` | 7 | > 0 |

Table CHECK `chk_app_settings_delivery_fee`: all five > 0 except base `>= 0`; monotonic
`upto_2 <= upto_3 <= upto_5`.

Hours stay on `restaurant_settings` (existing `TIME` columns; `id = 1`). No schema change there.

### B2. Code contract

- New `src/lib/deliveryFee.ts` (mirrors `src/lib/riderPayout.ts`):
  - `DEFAULT_DELIVERY_FEE_CONFIG` — env-backed defaults using the existing env names
    (`DELIVERY_FEE_UPTO_2KM/3KM/5KM`, `AFTER_5KM_BASE`, `AFTER_5KM_PER_KM`), so existing clone
    envs keep working.
  - `deliveryFeeConfigFromRow(row)` — safe parse, falls back per field on invalid values.
  - `validateDeliveryFeeConfig(config)` — whole rupees, 1–10 000, monotonic slabs.
  - `calculateDeliveryFee(distanceKm, config = DEFAULT_DELIVERY_FEE_CONFIG)` — same math as
    today; invalid distance still throws `RangeError`.
- Server read helper (same shape as `getRiderPayoutConfig`) loads `app_settings id='global'` and
  falls back to defaults with a warning.
- `checkout/page.tsx` (server) loads the config and passes it to `CheckoutForm`; every
  client-side `calculateDeliveryFee(...)` call site passes that config. Server paths
  (`computeOrderPricing`, `quoteDeliveryFee`) load the config themselves and stay authoritative.
- `updateAppSettings` accepts the five fields; if any is present, all five are required together
  and validated. Hours use a new admin action `updateOperatingHours(openTime, closeTime)`
  (`restaurant_settings id=1`), validating `HH:MM`, both-or-neither, and rejecting
  `open === close`.
- New Settings tab `delivery` (tab union + nav) rendering `DeliverySettingsForm` with the five fee
  fields and open/close time inputs. It calls the existing settings action pattern and shows
  field errors inline.

### B3. Acceptance

- **AC-B1** With no DB row change, fees for equal distances are identical to today
  (30/35/45/beyond-5 formula); existing `pricing` tests stay green.
- **AC-B2** Owner saves `40/50/60/20/9`; checkout displays and `computeOrderPricing` charges the
  saved values for the matching distance.
- **AC-B3** Invalid config (zero, non-monotonic slabs, incomplete five-field update) returns an
  error and writes nothing (action + DB CHECK).
- **AC-B4** Owner saves `10:00–22:00`; a server-side `createOrder` at 23:00 is refused with the
  closed message even if the client is bypassed; `open === close` is refused.
- **AC-B5** A clone with no saved settings still uses env/default fees (no crash when the row is
  missing or the read fails).
- **AC-B6** No restaurant-specific values in code/migration/tests.

## 6. Workstream C — P-8 audited owner delivery override

### C1. Data contract (new migration)

`orders` new columns:

| Column | Type | Notes |
|---|---|---|
| `delivery_override_at` | `TIMESTAMPTZ` | NULL unless an override completed the delivery |
| `delivery_override_by` | `TEXT` | `'owner'` (session is role-scoped; no admin user id exists) |
| `delivery_override_reason` | `TEXT` | required when overriding, 3–500 chars |

No RPC change: the override reuses `deliver_order(order_id, rider_id, earning)`, so pickup proof
and the status guard stay enforced inside the DB.

### C2. Code contract

- New action `ownerConfirmDelivery(orderId, reason)` (`ownerActions.ts`, admin-gated,
  `isValidUUID`, reason 3–500 chars):
  1. Load order; require `order_status='out_for_delivery'`, `rider_id NOT NULL`,
     `pickup_otp_verified_at NOT NULL`.
  2. Resolve earning exactly like the rider path: stored `rider_earning` when > 0, else
     `calculateRiderPayout(distance_km, current config)`; if neither exists, refuse with the
     rider path's "ask the owner to re-dispatch" message (no invented amount).
  3. Call `deliver_order` RPC; on failure surface its message.
  4. Stamp `delivery_override_at/by/reason` on the delivered row. If the stamp fails, return an
     error that says delivery succeeded but the audit stamp must be retried; a retry on an
     already-delivered order re-stamps when the override fields are still NULL.
- UI: `OrderCard` shows **Mark delivered (override)** only for `out_for_delivery` orders with a
  rider; it opens a required-reason confirm and calls the new action through
  `OwnerDashboardClient`. The order card shows an "Owner override" badge + reason once recorded.
- Rider side: `handleDelivered` (`src/app/rider/dashboard/page.tsx:405-422`) calls
  `getCurrentPosition()` before `markOrderAsDeliveredRider`, so a stale stored position is
  refreshed on the Deliver tap.

### C3. Acceptance

- **AC-C1** A rider-assigned order out for delivery with verified pickup can be completed by the
  owner with a reason; `deliver_order` is called once and `riders.total_deliveries/earnings`
  move once; `orders.rider_earning` is persisted; the three override fields are set.
- **AC-C2** Missing pickup proof, wrong status, no rider, or a reason shorter than 3 chars is
  refused server-side; no delivery/audit mutation.
- **AC-C3** A retry after a lost response does not double-credit; it only fills a missing audit
  stamp.
- **AC-C4** The rider path is unchanged: still requires fresh GPS within 200 m and pickup proof.
- **AC-C5** The owner override is visible in the order card and in DB rows (audited).

## 7. Workstream D — P-9 rider-shows-OTP handover

### D1. Server contract (no migration)

Refactor the existing verification core out of `verifyPickupOtp` into a shared helper
(`verifyPickupCodeForOrder(orderId, code, { orderLimitUntil })`) that keeps: status checks,
expiry refresh, hashed compare, attempts increment, lockout. Two callers:

- `verifyPickupOtp(sessionToken, orderId, riderId, code)` — unchanged externally (rider auth +
  ownership), still used by API/tests.
- **New** `verifyPickupOtpByOwner(orderId, code)` (admin-gated): per-order `rateLimit(10/min)`
  plus the existing attempts/lockout row budget; on success sets
  `order_status='out_for_delivery'` + `pickup_otp_verified_at` (same transition the rider path
  performs).

**New** `getRiderPickupOtp(sessionToken, orderId, riderId)` (rider-gated):
- verify rider session matches `riderId`; require `orders.rider_id = riderId` and
  `order_status='awaiting_pickup_otp'`;
- rate-limited per rider/order;
- returns `{ otp, expiresAt }` by decrypting `otp_code_enc`; never returns the hash, attempts
  internals, or another order's code. Legacy plaintext rows fall back the same way the owner
  read does today.

### D2. UI swap

- **Owner:** `PickupOtpPanel` becomes a *verify* panel — numeric input, submit, error/remaining
  attempts, locked-out state. It no longer displays the code.
- **Rider:** `TerminalView` at `awaiting_pickup_otp` replaces `OtpEntry` with a
  `PickupCodeDisplay` that polls `getRiderPickupOtp` every 5 s and shows the big code + countdown;
  the owner's verification flips the status and the rider dashboard refresh advances the card.
- Return-handback OTP (`ReturnOtpPanel`) is out of scope and unchanged.

### D3. Acceptance

- **AC-D1** On arrival the rider app shows the code; the owner app no longer renders it.
- **AC-D2** Owner entering the correct code moves the order to `out_for_delivery` and sets
  `pickup_otp_verified_at`; the rider card advances after refresh.
- **AC-D3** Wrong codes increment attempts, trigger lockout after the existing budget, and never
  change status; 11 owner attempts/minute are throttled.
- **AC-D4** A rider can read only their own assigned `awaiting_pickup_otp` order's code; another
  rider, an unassigned order, or a non-awaiting order returns an error; anon cannot read it.
- **AC-D5** DB still stores only the keyed hash + sealed copy (VC-2.4a holds).
- **AC-D6** Updated tests: vc-2.4 pickup tests, lifecycle tests, and E2E handover flows now drive
  owner-verify/rider-display instead of the old direction.

## 8. Non-goals

- Customer delivery-fee **re-pricing** or coupling to rider payout (P-7 decision).
- Owner web push / email (T-3 separate spec) and any customer messaging (P-5 deferred).
- Return-handback OTP flip, penalties, force-close evidence, payout review (R-4/R-5/R-6/R-8).
- Multi-tenant per-restaurant settings; clone values stay env / `docs/clone-config.sql`.
- Historical order re-pricing or rider settlement rewrites.

## 9. Global constraints

- TypeScript strict, no `any`; server actions return `{ success, data?, error? }`.
- Migrations additive and restaurant-neutral; never edit already-shipped migrations; register new
  files in `scripts/apply_migrations.mjs` and regenerate `src/types/database.types.ts`.
- Do not change `src/lib/razorpay.ts` or `src/lib/auth.ts` (approval-gated per `AGENTS.md`).
- No new external billable API calls in this batch.
- Preserve invariants: money (COD total > 0, paid only on capture, refunded only on provider
  refund), dispatch (`out_for_delivery` requires verified pickup or explicit audited bypass;
  delivered requires ownership + proof), identity/PII/tenancy rules.
- Verification per `AGENTS.md`: targeted Vitest + lint per task (Tier 1), build for behavior
  changes (Tier 2), full lint/static/unit/build before the batch is declared done (Tier 3).

## 10. Risks / open items

1. **Client fee display vs server charge:** `CheckoutForm` currently computes fees client-side
   from env defaults. Passing the DB config from the server page is required so display equals
   charge; a mismatch is a money bug. The server recompute remains authoritative.
2. **Deliver-tap refresh:** `getCurrentPosition()` may fail (permissions/GPS); the rider action
   still fails closed with the existing message — no silent bypass.
3. **Override audit stamping is a second write** after `deliver_order`; the retry path must be
   idempotent and is explicitly tested.
4. **P-9 rider code visibility is inherent** to the flip; ownership + status checks and the
   unchanged DB hashing limit exposure to the assigned rider.
5. **Hours are restaurant-local wall time** (`isWithinOperatingHours` uses server local time);
   this batch does not add timezone handling.
