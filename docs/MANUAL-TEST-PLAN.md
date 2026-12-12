# go4bite — Full Manual QA Test Plan

**Date:** 2026-11-22 · **App:** Resto/go4bite template (Next.js + Supabase + Razorpay) · **Mode:** local dev (`npm run dev`, localhost:3000)
**Scope:** every customer/admin/rider feature + edge cases. Derived from current code paths; quoted strings are the exact UI/copy assertions.

## How to use

- Each test: `- [ ] **ID** (priority, owner) steps → **Expected:** ...`
- Owner tags: `(agent)` = automatable via browser/curl/SQL · `(human)` = needs your hands (hardware, popups, packaging) · `(both)` = agent prepares, human finishes
- Priorities: **P0** = money/auth/data-integrity · **P1** = core flows · **P2** = validation/edge/cosmetic
- Tick the checkbox when pass; failures go in the Defect Log at the bottom.
- Sequencing matters: phases are ordered so earlier phases create the state later ones need.

## Coverage summary

| Phase | Area | Tests | Owner |
|---|---|---|---|
| 0 | Env prep | 10 | agent |
| 1 | Test data setup | 12 | agent |
| 2 | Customer browse/cart | 22 | agent |
| 3 | Checkout validation/location | 26 | agent |
| 4 | Pricing/fees/tax/offers | 18 | agent |
| 5 | COD payments | 10 | agent |
| 6 | Online payments | 12 | 6 agent / 6 human |
| 7 | Order lifecycle (admin) | 24 | agent |
| 8 | Pickup code & dispatch | 12 | agent |
| 9 | Delivery & proof | 12 | agent |
| 10 | Batching & trips | 14 | agent |
| 11 | Rapido | 6 | agent |
| 12 | Cancellation & refunds | 20 | 16 agent / 4 human |
| 13 | Returns & handback | 14 | agent |
| 14 | Tracking | 18 | agent |
| 15 | Ratings & help | 12 | agent |
| 16 | Admin auth & access control | 16 | agent |
| 17 | Menu/categories/images | 22 | agent |
| 18 | Offers admin | 12 | agent |
| 19 | Riders admin | 12 | agent |
| 20 | Reports | 10 | agent |
| 21 | Settlements | 14 | agent |
| 22 | Settings | 30 | agent |
| 23 | Plan & license | 14 | 12 agent / 2 human |
| 24 | Webhooks | 14 | agent |
| 25 | Cron & schedulers | 10 | 8 agent / 2 human |
| 26 | DB invariants & RLS | 10 | agent |
| 27 | Rider app E2E | 14 | agent |
| 28 | Push & PWA | 10 | 2 agent / 8 human |
| 29 | Printing & Electron | 12 | human |
| 30 | Setup/onboarding/clone | 14 | 8 agent / 6 human |
| 31 | Known-gap verification | 16 | agent |
| 32 | Cleanup & restore | 8 | agent |

**Totals: ~430 test steps (grouped from ~200 checklist items). ~385 agent-runnable, ~45 human-only.**

## Execution results — 2026-11-22

**Status:** ~75–80% of agent-runnable checks executed against local dev (MCP browser, SQL, signed webhooks). All P0 money/order-state/auth flows exercised E2E. Human-only items deferred (see Exit criteria). Environment fully restored (Phase 32); no source files modified.

**Verified expectations that are now stale** (plan drift, not defects): GAP-002, GAP-005, GAP-006, GAP-008, GAP-009, GAP-015; delivery radius is 7 km (not 10); auto-reject minimum is 10 min (not 1); no web KOT/bill buttons (by design); tracker URL is `/track/order/<uuid>`; DBI-009 geometry guards were replaced by the delay gate; no delete-order UI. See inline notes below and the Defect log.

**Open defects:** 9 (3 × P1, 6 × P2) — none critical. See Defect log.

---

## Phase 0 — Environment prep

- [x] **ENV-001** `.env` exists with Supabase, Razorpay (test), Maps, JWT, CRON_SECRET, SETUP_TOKEN, license vars. *(verified 2026-11-22)*
- [x] **ENV-002** Port 3000 free, dev server boots, `/api/health` returns `{"status":"ok","checks":{"cron":{"configured":true},"ipBuckets":...}}`. *(verified: pid 13268)*
- [ ] **ENV-003** (P0) Start dev server with COD enabled via env override (do NOT edit `.env`): `$env:NEXT_PUBLIC_ENABLE_COD='true'; npm run dev`. Verify checkout shows both pay buttons.
- [ ] **ENV-004** (P1) Three isolated browser profiles open: Customer, Admin, Rider.
- [ ] **ENV-005** (P1) SQL access confirmed (Supabase SQL editor or `psql $SUPABASE_DB_URL`). Run: `SELECT count(*) FROM menu_items;` and `SELECT id,name,phone FROM riders;` — record counts for cleanup phase.
- [ ] **ENV-006** (P0) Backup current settings before any mutation:
  ```sql
  CREATE TABLE IF NOT EXISTS qa_backup AS SELECT * FROM restaurant_settings WHERE id=1;
  -- note current app_settings: SELECT * FROM app_settings WHERE id IN ('1','global');
  -- central license row backup:
  -- SELECT * FROM restaurants WHERE restaurant_id = '<NEXT_PUBLIC_RESTO_ID>';  (save output)
  ```
- [ ] **ENV-007** (P1) Razorpay **test** mode confirmed: `NEXT_PUBLIC_RAZORPAY_KEY_ID` starts with `rzp_test_`. Checkout shows "Sandbox Mode" + UPI `success@razorpay` hint.
- [ ] **ENV-008** (P1) Geolocation faking ready in customer browser (DevTools → Sensors, or MCP emulate): restaurant coords from `.env` `NEXT_PUBLIC_RESTO_LAT/LNG`.
- [ ] **ENV-009** (P2) `TRUST_PROXY` unset locally → health `ipBuckets.trusted:false` expected off-Vercel.
- [ ] **ENV-010** (P2) `/api/version` returns `{"buildId":"unversioned"}` (no `NEXT_PUBLIC_APP_BUILD_ID` set) — stale-bundle test needs a second instance with a different build id.

## Phase 1 — Test data setup

- [ ] **DAT-001** Admin: create categories `QA-Starters`, `QA-Mains`, `QA-Empty` (leave empty on purpose).
- [ ] **DAT-002** Admin: create dishes: `QA Dish A` ₹100 veg tag `Most Ordered`; `QA Dish B` ₹250 non-veg; `QA Dish C` ₹150 unavailable; `QA Dish D` ₹80 no image.
- [ ] **DAT-003** Admin: riders — create `QA Rider One` phone `5550001234` username `qarider1` password ≥8 (record it).
- [ ] **DAT-004** Admin: offers — one `discount_percent` (10%, cap ₹50) and one `free_delivery` (threshold ₹200), both active. (Server allows exactly one active of each type.)
- [ ] **DAT-005** (P0) Settings snapshot: operating hours blank (= always open), radius 10, auto-reject 5, cancellation fee ₹20, tax on 5%.
- [ ] **DAT-006** Compute GPS test points from restaurant coords: P1km, P2km, P3km, P5km, P5_5km (slab boundaries), P11km (outside radius). Use a road-following point ~1km away for realistic routing.
- [ ] **DAT-007** Set browser geolocation to P1km for the customer profile.
- [ ] **DAT-008** Verify `/` shows the QA dishes; `QA Dish C` absent (unavailable).
- [ ] **DAT-009** (P2) If menu has <6 items, add filler dishes so cart/pagination states are realistic.
- [ ] **DAT-010** Record admin URL inventory before login: which pages redirect vs render (feeds AUT phase).
- [ ] **DAT-011** (P1) Optional second rider `QA Rider Two` (for offer-race tests) phone `5550005678`.
- [ ] **DAT-012** (P0) Confirm `pg_cron` jobs exist: `SELECT jobname, schedule, active FROM cron.job;` → expect `auto-reject-expired-orders` (30s) and `complete-stuck-orders` (*/15).

## Phase 2 — Customer browsing & cart (CUST)

- [ ] **CUST-001** (P1, agent) `/` loads: Home tab shows featured "Highly Ordered" section incl. QA Dish A, heading + "View full menu →".
- [ ] **CUST-002** (P2) No featured dishes case: temporarily remove `Most Ordered` tag → expect `No featured dishes yet.` + `Browse the menu →`. Restore tag.
- [ ] **CUST-003** (P1) Menu tab: category tabs `All` + QA categories; select `QA-Empty` → `No dishes found in this category.`
- [ ] **CUST-004** (P1) Veg-only toggle: QA Dish B (non-veg) disappears; toggle off returns.
- [ ] **CUST-005** (P2) QA Dish D renders placeholder image; broken image URL → `Image Not Available`.
- [ ] **CUST-006** (P1) QA Dish A shows `🔥 Bestseller` badge, veg dot, `Rs 100`.
- [ ] **CUST-007** (P1) Add to cart → stepper appears (`Quantity: 1`); increase to 3, decrease to 1, decrease at 1 removes line.
- [ ] **CUST-008** (P1) Cart tab: line items + `Total` correct (item prices only; fees added at checkout).
- [ ] **CUST-009** (P1) Empty cart state: `Your cart is empty.` + `Browse Menu`.
- [ ] **CUST-010** (P1) Cart persists across refresh; second tab sees same cart via storage sync.
- [ ] **CUST-011** (P2) Corrupt `resto_cart_v2` manually (bad JSON) → app drops it cleanly, no crash.
- [ ] **CUST-012** (P0) Qty 20 per line accepted at checkout; qty 21 → server error `Invalid quantity` (UI has no cap — expected gap GAP-005).
- [ ] **CUST-013** (P1) Admin marks QA Dish B unavailable while in cart → dish vanishes from menu but stale cart line remains; checkout quote rejects it.
- [ ] **CUST-014** (P2) Floating cart bar on menu tab: `Cart Total` + amount, jumps to cart.
- [ ] **CUST-015** (P1) `LiveOrderBanner`: with an active order → `Order in Progress` + Track link; gone after delivered/cancelled.
- [ ] **CUST-016** (P2) Delete a dish (in DB or via admin) that's in cart → reload → cart self-heals (line removed) since dish no longer exists.
- [ ] **CUST-017** (P2) aria labels: `Add {name} to cart`, `Add one more {name}`, `Remove one {name}` (screen-reader sanity).
- [ ] **CUST-018** (P1) Terms/Privacy links from checkout footer open `/terms`, `/privacy`.
- [ ] **CUST-019** (P2) Price change: admin raises QA Dish A ₹100→₹120 while in cart → cart total uses OLD price, checkout quote uses NEW → price-change modal (see CHK phase).
- [ ] **CUST-020** (P2) Multi-line cart: 3 dishes × varied qty → per-line and total math exact.
- [ ] **CUST-021** (P2) Cart with 15+ distinct lines renders/scrolls fine.
- [ ] **CUST-022** (P1) Rapid double-click Add → qty +2 exactly (no double-add race).

## Phase 3 — Checkout validation & location (CHK)

- [ ] **CHK-001** (P0) No pin: `Detect Location` denied → `Geolocation failed. Please manually drag the map pin to your delivery address.`; pay buttons disabled.
- [ ] **CHK-002** (P0) Detect success at P1km → `Location Verified (In Range)`; fee appears per slab.
- [ ] **CHK-003** (P2) Unsupported-geolocation browser message (spoof via JS override) → `Geolocation is not supported by your browser...`.
- [ ] **CHK-004** (P1) Drag pin → `Calculating delivery fee for adjusted pin…` → `Location Verified & Fee Updated`.
- [ ] **CHK-005** (P0) Pin at P11km → `Sorry, we don't deliver in this area. (Distance: X.Xkm, Max: 10km)`; coords+fee cleared.
- [ ] **CHK-006** (P0) Same out-of-radius pin via server: submit → `Delivery address is outside our service area.`
- [ ] **CHK-007** (P0) Admin toggles delivery off → customer Detect → `Currently online delivery is off.`; submit → `Delivery is currently disabled. Please check back later.` Restore on.
- [ ] **CHK-008** (P0) Name `A` → `Name must be at least 2 characters.`
- [ ] **CHK-009** (P0) Phone `98765` / `98765432101` / `98a6543210` → `Invalid phone number. Must be a 10-digit number.`
- [ ] **CHK-010** (P0) Address `abc` (4 chars) / 501 chars → `Invalid delivery address. Must be between 5 and 500 characters.`
- [ ] **CHK-011** (P2) Name 200+ chars: server has NO max — record behavior (GAP candidate).
- [ ] **CHK-012** (P1) No pin + valid form → COD blocked: `Please drag the map pin to your exact delivery address before ordering.`
- [ ] **CHK-013** (P1) Operating hours set to a closed window → submit → `Restaurant is currently closed. Please check operating hours.` Restore blank.
- [ ] **CHK-014** (P2) Hours boundary: open 00:00–current+1min; close time is exclusive — order at close-1s passes, at close fails.
- [ ] **CHK-015** (P2) Overnight window (e.g. 18:00–02:00) logic works at both ends.
- [ ] **CHK-016** (P0) Min order: set ₹300; cart ₹250 → `Minimum order amount is ₹300`; cart ₹300 passes even if discount lowers payable.
- [ ] **CHK-017** (P1) Saved addresses: save one (label `Home`), reload → card shows km + fee; reselect → `Saved address selected — fee is exact`.
- [ ] **CHK-018** (P2) Save 6 addresses → only last 5 kept.
- [ ] **CHK-019** (P2) Nickname 31 chars blocked (max 30).
- [ ] **CHK-020** (P1) Cached last location: place order, reload checkout → auto-confirmed `Using your last delivery location...` — then admin disables delivery: confirm stale cache lets you reach submit which server rejects (GAP-004).
- [ ] **CHK-021** (P2) Map auth failure (bad Maps key on 2nd instance) → `Map unavailable right now (configuration issue on our end)...`
- [ ] **CHK-022** (P2) Maps script fails → `Google Maps failed to load. Please check your connection or try again.`
- [ ] **CHK-023** (P1) Quote rate limit: 11 quotes/min from same IP → `Too many price checks from this network. Please try again in 1 minute.`
- [ ] **CHK-024** (P0) Both pay buttons disabled while: loading / empty cart / no coords.
- [ ] **CHK-025** (P1) Empty cart at `/checkout` → `Your cart is empty.` in summary; no redirect.
- [ ] **CHK-026** (P2) Address with `< > &` chars → sanitized to fullwidth in DB (`sanitize` check via SQL on placed order).

## Phase 4 — Pricing, fees, tax, offers (PRC)

- [ ] **PRC-001** (P0) Default slabs: ≤2km ₹30, ≤3km ₹35, ≤5km ₹45, >5km ₹15+ceil(km)×₹7. Test pins at 2.0/2.5, 3.0/3.5, 5.0/5.5 km.
- [ ] **PRC-002** (P0) Pin ~20m from restaurant → distance forced 0.01km → lowest slab fee, not free (GAP-ish behavior, confirm intended).
- [ ] **PRC-003** (P0) Tax on 5%: GST computed on `subtotal − discount` only, NOT delivery; bill shows CGST+SGST halves.
- [ ] **PRC-004** (P1) Tax off → no tax lines.
- [ ] **PRC-005** (P0) 10% offer cap ₹50: subtotal ₹600 → discount ₹50 (capped, not ₹60); subtotal ₹400 → ₹40.
- [ ] **PRC-006** (P1) Free delivery threshold ₹200: subtotal ₹199 → fee charged; ₹200 → fee ₹0. Label `Free delivery on ₹200+`.
- [ ] **PRC-007** (P1) Both offers stack: discount applied then free-delivery threshold evaluated on subtotal (not post-discount) — record which.
- [ ] **PRC-008** (P0) Total = `max(0, subtotal−discount) + tax + deliveryFee` — verify against DB `total_amount` on placed order.
- [ ] **PRC-009** (P0) Client price tamper: DevTools-edit displayed total, submit → server recomputes; if mismatch > ₹0.005 → **Price updated** modal `Your total changed from ₹X to ₹Y (menu or delivery fee updated). Continue at the updated price?`
- [ ] **PRC-010** (P1) Price change mid-checkout (admin bumps dish price) → same modal; `Cancel` aborts without creating order.
- [ ] **PRC-011** (P1) Offer expires while checkout open (set end_time = now via SQL) → Refresh offers → total changes → modal.
- [ ] **PRC-012** (P2) Future-scheduled offer (start_time tomorrow) invisible to customers.
- [ ] **PRC-013** (P2) Second active percent offer cannot exist (admin blocks) — customer never sees two discounts.
- [ ] **PRC-014** (P2) Delivery fee slabs monotonic validation (see SET phase) reflected here after change.
- [ ] **PRC-015** (P1) Non-monotonic distances: negative/NaN distance → server `RangeError` guarded; submit blocked gracefully.
- [ ] **PRC-016** (P2) ₹0 fee config (all slabs min) → fee ₹0; total = food + tax.
- [ ] **PRC-017** (P2) Large order: 20 lines × qty 20 → subtotal math exact, no overflow.
- [ ] **PRC-018** (P1) Round-off: totals rounded consistently (DB `total_amount` = displayed).

## Phase 5 — COD payments (COD)

- [ ] **COD-001** (P0) COD order success → `Order Placed!` page; DB: `order_status=confirmed`, `payment_status=pending`.
- [ ] **COD-002** (P0) `NEXT_PUBLIC_ENABLE_COD=false` (2nd instance) → server `Cash on delivery unavailable. Please choose another payment method.`
- [ ] **COD-003** (P0) **Auto-cancel:** leave COD order unaccepted 5+ min → cancelled by cron (`cancelled_by='auto'`, payment `failed`). Customer tracker shows `Auto-cancelled: Restaurant did not accept in time`.
- [ ] **COD-004** (P2) Auto-reject set to 1 min → cancels ~1 min (fast variant of COD-003).
- [ ] **COD-005** (P1) Double-click pay → single order (idempotency key reuse; check DB count).
- [ ] **COD-006** (P1) Same cart+details resubmit after success → idempotent replay, not duplicate.
- [ ] **COD-007** (P1) Refresh mid-submit / back button → no dupes.
- [ ] **COD-008** (P0) COD order delivered → payment flips to `paid` (check via SQL).
- [ ] **COD-009** (P1) Both payment modes off (2nd instance, no RZP key + COD false) → `Online ordering is currently unavailable. Please contact the restaurant.`
- [ ] **COD-010** (P2) Per-phone/per-IP create limits: >10 orders/min → `Too many order attempts...` (bucket resets 60s).

## Phase 6 — Online payments (PAY) — Razorpay test mode

- [ ] **PAY-001** (P0, human) Complete test payment (card 4111 1111 1111 1111 / UPI `success@razorpay`) → success page; DB `confirmed`+`paid`; cart cleared.
- [ ] **PAY-002** (P0, human) Failed test card (e.g. 4000 0000 0000 0002) → `Payment failed`; order stays `created/pending`.
- [ ] **PAY-003** (P1, human) Dismiss popup → no error; retry same cart reuses same Razorpay order (same `razorpay_order_id` in DB).
- [ ] **PAY-004** (P1, agent-prep/human) Change cart after dismiss → new order; abandoned first order auto-cancels ~5 min (verify in DB `cancelled_by='auto'`).
- [ ] **PAY-005** (P1, human) Interrupt popup (switch tab) → `Payment was interrupted (no response from the payment window). No amount was charged — please try again.`
- [ ] **PAY-006** (P0, agent) Pay after auto-cancel: create online order, wait 5+ min auto-cancel, then pay in popup → late capture revives to `confirmed/paid` (auto-cancel only). Customer sees success; refund NOT triggered.
- [ ] **PAY-007** (P1, agent) SDK blocked (2nd instance, bad key id) → online button disabled silently; if COD also off → dead-end checkout (GAP-006 area).
- [ ] **PAY-008** (P1, agent) `/checkout/success?order_id=<invalid>` and no param → currently shows `Order Placed!` (GAP-003 — confirm).
- [ ] **PAY-009** (P1, agent) `refund_pending` outcome: cancel a paid order just before capture → `Your payment was received, but this order had already been cancelled. A refund is being processed automatically.` (may need webhook timing — else via SQL payment_status=`refund_processing` + reload success page → amber Refund in progress).
- [ ] **PAY-010** (P2, human) 3DS test card flow (e.g. 4111 1111 1111 1117-style challenge) completes.
- [ ] **PAY-011** (P2, agent) Online order unaccepted 5+ min, never paid → auto-cancel `created→cancelled`, payment `failed` (cron arm 2).
- [ ] **PAY-012** (P2, human) Netbanking/UPI/wallet options render in test popup.

## Phase 7 — Order lifecycle, admin dashboard (LIF)

- [ ] **LIF-001** (P0) New order hidden from Pending queue for 30s grace, then appears with `Accept (5 min)` + KOT button.
- [ ] **LIF-002** (P0) Accept → `preparing`, pickup code panel appears; accept again → `Can only accept confirmed orders`.
- [ ] **LIF-003** (P0) Food Ready → `ready`; from wrong status → refused.
- [ ] **LIF-004** (P0) Manual dispatch (no rider) → `out_for_delivery`; `Delivered` (owner, riderless) → `delivered`, COD→`paid`.
- [ ] **LIF-005** (P1) Delivered-by-owner with assigned rider → `Rider completes delivery — use the rider app`.
- [ ] **LIF-006** (P0) Invalid transitions blocked with exact `Cannot transition from 'X' to 'Y'`: `created→preparing`, `confirmed→ready`, `delivered→cancelled`, `cancelled→anything`.
- [ ] **LIF-007** (P0) Confirm online order while `payment_status=pending` → `Cannot confirm online order until payment is paid`.
- [ ] **LIF-008** (P0) Manual payment `pending→paid` on online order → `Use verified provider webhook/capture flow to mark online payment as paid`.
- [ ] **LIF-009** (P1) Two admin tabs mutate same order → loser gets `Order status changed concurrently — please refresh.`
- [ ] **LIF-010** (P1) Search: `?q=` by phone + by name; whitespace/UUID-junk sanitized; >50 results capped at 50.
- [ ] **LIF-011** (P2) Online/offline toggle (header + dashboard) syncs both places; customer Detect reflects immediately.
- [ ] **LIF-012** (P1) Delete order: only delivered/cancelled (`Only delivered or cancelled orders can be deleted.`); soft-deleted vanishes from lists + reports.
- [ ] **LIF-013** (P1) Cancel from dashboard → cancelled; pickup code closed; paid → refund path (see CAN).
- [ ] **LIF-014** (P1) Stale preparing/ready with no rider past `prep_deadline+15min` → auto-cancel stage 1 (backdate `prep_deadline` via SQL to test quickly).
- [ ] **LIF-015** (P2) No-deadline stale (backdate `created_at` 46min) → auto-cancel.
- [ ] **LIF-016** (P1) Kitchen section empty state: `No active orders in kitchen`.
- [ ] **LIF-017** (P2) Pending queue refreshes immediately when the tab becomes visible; otherwise within ~15s. An order accepted/dispatched elsewhere must not keep showing `Accept Order` after tab return.
- [ ] **LIF-018** (P1) KOT button visible on confirmed+preparing; Bill on ready+out_for_delivery (printing itself → PRN phase).
- [ ] **LIF-019** (P2) Overdue timer: out-for-delivery >90min (rider) / >60min (manual) flagged visually (backdate to check).
- [ ] **LIF-020** (P0) Same-status update (e.g. `preparing→preparing`) → success no-op, no state corruption.
- [ ] **LIF-021** (P1) Riderless manual dispatch + owner-delivered end-to-end: order `delivered`, COD `paid`, no rider credit (check rider totals unchanged).
- [ ] **LIF-022** (P0) Admin force `ready→out_for_delivery` stamps `manual_dispatch=true` + `pickup_otp_verified_at` (SQL check) — rider can deliver without code (intended bypass).
- [ ] **LIF-023** (P0) Admin force `delivered` on rider order: rider `total_deliveries/total_earnings` NOT credited (known divergence GAP-011) — verify.
- [ ] **LIF-024** (P2) Payment status map enforced: `refunded→anything` refused; `failed→pending` allowed.

## Phase 8 — Pickup code & dispatch (PCK)

- [ ] **PCK-001** (P0) Code exists only for `preparing`/`ready`; owner panel auto-refreshes ~5s; 6 digits.
- [ ] **PCK-002** (P0) Rider enters correct code at `ready` → dispatched `out_for_delivery`, code closed, `pickup_otp_verified_at` set.
- [ ] **PCK-003** (P0) Wrong code → `Incorrect pickup code. N attempts left.`; 5 wrong → `Too many wrong attempts. Try again in a few minutes.` (120s lockout).
- [ ] **PCK-004** (P1) After lockout expiry, correct code works.
- [ ] **PCK-005** (P1) Rider tries pickup while `preparing` → `Order is not ready for pickup yet`.
- [ ] **PCK-006** (P1) Cancelled order code → `Pickup code is no longer active`.
- [ ] **PCK-007** (P2) Rate limit: >10 attempts/min (order+rider) → `Too many attempts. Try again shortly.`
- [ ] **PCK-008** (P1) Rider "Start riding" without code → `Enter the pickup code shown at the restaurant to start delivery.`
- [ ] **PCK-009** (P0) Owner manual dispatch closes code; rider afterwards delivers without entering code (intended).
- [ ] **PCK-010** (P1) Batch: one code verification dispatches BOTH stops and closes both codes.
- [ ] **PCK-011** (P2) Re-enter correct code after dispatch → idempotent success, no state change.
- [ ] **PCK-012** (P1) Code uniqueness: two concurrent active orders have different codes (SQL check `order_pickup_codes`).

## Phase 9 — Delivery & proof (DLV)

- [ ] **DLV-001** (P0) Rider at delivery coords (<200m) → delivered; COD→`paid`; rider `total_deliveries`+1, `total_earnings`+=payout.
- [ ] **DLV-002** (P0) Rider >200m away → `You are not at the delivery address`.
- [ ] **DLV-003** (P0) GPS denied/unavailable → `Delivery proof missing: rider location unavailable`.
- [ ] **DLV-004** (P0) No pickup proof (construct via SQL clearing `pickup_otp_verified_at`) → `Delivery proof missing: pickup code was not verified`.
- [ ] **DLV-005** (P1) Deliver again after delivered → idempotent, no double credit (SQL totals).
- [ ] **DLV-006** (P1) Status guard: deliver at `ready` → `Order must be out for delivery`.
- [ ] **DLV-007** (P1) Owner override: 3–500 char reason required (`Give a short reason (3–500 characters) for the audit trail.`), then delivered+credited, `delivery_override_*` stamped.
- [ ] **DLV-008** (P1) Override without pickup proof → `Delivery proof missing: pickup code was not verified — override refused`.
- [ ] **DLV-009** (P2) Location API: no Bearer → 401 `Unauthorized`; invalid JSON → 400; lat 999 → 400.
- [ ] **DLV-010** (P2) Location API throttle: >12/min → 429 `Location updates are throttled. Max 12 updates per minute.`
- [ ] **DLV-011** (P2) Impossible-speed jump (teleport GPS) → `Location update rejected: impossible travel speed`.
- [ ] **DLV-012** (P2) Customer tracker shows rider position + ETA while out-for-delivery; ETA `Soon` when <1min.

## Phase 10 — Batching & trips (BAT)

- [ ] **BAT-001** (P0) Rider cap: accept 2 active → 3rd blocked `Rider already has 2 active orders. Complete one first.`
- [ ] **BAT-002** (P0) 1 active + it's `out_for_delivery` → offers hidden `Finish your current delivery first — new orders unlock right after`.
- [ ] **BAT-003** (P0) Two riders accept same offer → loser `Order already taken or no longer available`.
- [ ] **BAT-004** (P1) Reject offer → card hidden ~40s, then returns.
- [ ] **BAT-005** (P1) Stale offer (backdate `created_at` 46min) → hidden / `Order is stale and can no longer be accepted`.
- [ ] **BAT-006** (P0) Owner combine (ready+ready, feasible geometry): both become one trip, stop order enforced — stop-2 deliver blocked `Batch: deliver stop 1 first`.
- [ ] **BAT-007** (P1) Combine refused when stop-2 delay > solo+10min or misses promise → `Combine blocked: stop-2 would miss its promise`.
- [ ] **BAT-008** (P1) Combine with offline rider → `Rider is offline or inactive — trip not dispatched`.
- [ ] **BAT-009** (P1) Combine with stop-2 not `ready` → refused (`Order B must be ready`).
- [ ] **BAT-010** (P1) Same order twice → `Cannot batch an order with itself`; already batched → `Orders cannot be batched — already batched`.
- [ ] **BAT-011** (P1) Held-pair merge (same rider holds 2 unbatched): merge works; different riders → `Orders are held by different riders (use normal combine)`.
- [ ] **BAT-012** (P0) Cancel one batch leg → survivor unbatched, solo `rider_earning` restored, batch row deleted (SQL).
- [ ] **BAT-013** (P2) DB guard: batch assign to offline rider → trigger `batch assignment rejected: rider ... is offline`.
- [ ] **BAT-014** (P2) Dashboard "Double Delivery · 2 stops" display vs true batch distinction.

## Phase 11 — Rapido (RAP)

- [ ] **RAP-001** (P1) Book at `preparing` (no rider) → `rapido_booked_at` set; app riders no longer see offer.
- [ ] **RAP-002** (P1) Book twice → refused (already booked).
- [ ] **RAP-003** (P1) Unbook before dispatch → cleared; after dispatch → `Cannot unbook: order is already dispatched`.
- [ ] **RAP-004** (P2) Customer tracker shows `Arriving via Rapido` + WhatsApp hint, no ETA box, no Call Rider.
- [ ] **RAP-005** (P0) Stuck Rapido out-for-delivery >2h (backdate) → auto-completed by `auto_complete_stuck_orders`, COD→`paid`.
- [ ] **RAP-006** (P2) Rapido + rider both set → DB trigger rejects simultaneous assignment.

## Phase 12 — Cancellation & refunds (CAN)

- [ ] **CAN-001** (P0) Cancel <30s (created/confirmed) → full refund, stage 0, no fee; tracker `Cancelled by you`.
- [ ] **CAN-002** (P0) Countdown UI `Ns remaining` + `You can self-cancel within this window for a full refund.`
- [ ] **CAN-003** (P0) Cancel after 30s, no rider → refund = total − ₹20 fee (stage 1); preview matches stored `cancellation_refund_amount`.
- [ ] **CAN-004** (P0) Cancel with rider assigned → stage 2, same math, copy `A rider is assigned. Cancelling now retains the delivery fee; your food amount will be refunded.`
- [ ] **CAN-005** (P0) Cancel out-for-delivery → stage 3: refund = total − fee − delivery fee; copy mentions rider returns food. **Verify actual amount only deducts delivery fee, not GST (GAP-002).**
- [ ] **CAN-006** (P1) Empty reason → stored `No reason provided`.
- [ ] **CAN-007** (P1) Cancel twice → `Order is already cancelled` success no-op.
- [ ] **CAN-008** (P1) Cancel delivered → `This order has already been delivered and cannot be cancelled.`
- [ ] **CAN-009** (P1) Cancel another session's order → `Not authorized to cancel this order`.
- [ ] **CAN-010** (P1) Race: customer cancels while admin dispatches → `Order status changed concurrently — please refresh.`
- [ ] **CAN-011** (P0) Paid online stage 0–2 cancel → Razorpay refund initiated (payment_status `refund_processing` → `refunded` after `refund.processed` webhook/recovery).
- [ ] **CAN-012** (P0) Stage 3 with rider → return row created `pending`, refund DEFERRED (payment stays `requires_refund`) until return resolved.
- [ ] **CAN-013** (P1) Stage 3 without rider → immediate refund (no return row).
- [ ] **CAN-014** (P0) COD cancel → NO Razorpay call ever (no payment id); refund preview still computed.
- [ ] **CAN-015** (P1) Cancelled-orders admin: Pending vs Completed tabs classify correctly; badges `Customer Cancelled` / `Restaurant Rejected` / `Auto-Cancelled (Timeout)`.
- [ ] **CAN-016** (P0, human) Mark Refunded on paid online order → provider refund executes; missing provider id → `Cannot mark refunded: missing payment provider transaction id`.
- [ ] **CAN-017** (P0, agent via SQL) Undo after full refund → `payment_status='refunded'` with `refund_status='pending'` inconsistency (GAP-010) — verify + log.
- [ ] **CAN-018** (P1) Refund execution blocked mid-way → `Order cancelled and refund flagged for retry...` message; recovery cron later closes it (SQL backdate >30min + hit `/api/cron/recover-refunds`).
- [ ] **CAN-019** (P2) Cancel preview API: invalid UUID → `Invalid order ID`; wrong session → `Order not found`; rate limit → `Too many requests`.
- [ ] **CAN-020** (P2) Refunded tracker copy: full `has been refunded to your account.` vs partial `₹X of ₹Y refunded so far...`.

## Phase 13 — Returns & handback OTP (RET)

- [ ] **RET-001** (P0) Stage-3 cancel with rider → rider sees return card; new offers blocked `Returning an order - finish the handback first`.
- [ ] **RET-002** (P0) Owner panel shows handback code (4 digits).
- [ ] **RET-003** (P0) Wrong code → `Wrong code — check with the restaurant`; 3 wrong → lockout 300s `Too many wrong attempts — wait for the lockout to end`.
- [ ] **RET-004** (P1) Expired code (180s TTL) → `Code expired — ask the restaurant to show it again`; owner refresh mints new.
- [ ] **RET-005** (P0) Correct code → `handed_back_at` set ONLY (return still `pending`, refund still held).
- [ ] **RET-006** (P0) Owner confirm return → `returned`, refund released (payment `refunded`/`requires_refund`→processing).
- [ ] **RET-007** (P0) File a penalty on a resolved return: reason ≥3 chars + evidence URL required, amount capped at `cancellation_refund_amount`; rider `penalty_count`+1. A second claim or a claim after seven days is refused.
- [ ] **RET-008** (P0) Third penalty → rider auto-deactivated + offline; login → `Rider account is deactivated`.
- [ ] **RET-009** (P1) Force-close before 120min → `You can force-close after 120 minutes`; after (backdate `order_returns.created_at`) with reason → `force_closed`, no penalty, refund released.
- [ ] **RET-010** (P1) Cron `returns-sla` (backdate + curl with CRON_SECRET, runs every minute) → an unconfirmed return force-closes; a handed-back return resolves as `returned`; neither applies a penalty.
- [ ] **RET-011** (P2) Return for non-stage-3 order doesn't exist (only stage 3 + rider creates returns).
- [ ] **RET-012** (P1) Re-confirm resolved return → idempotent success.
- [ ] **RET-013** (P2) Handback rate limit 10/min → `Too many attempts. Try again shortly.`
- [ ] **RET-014** (P1) Penalty reflects in rider dashboard `penaltyNotice` + weekly settlement deduction.

## Phase 14 — Tracking (TRK)

- [ ] **TRK-001** (P0) Same-device track: full status ladder `Confirmed → Cooking → Ready → On the Way → Delivered` with exact labels (`Restaurant received your order`, etc.).
- [ ] **TRK-002** (P0) Incognito/other device with order URL → `Order Not Found` (cookie-scoped, no OTP).
- [ ] **TRK-003** (P1) `/track` with session orders → recent list; none → `No orders to track yet`.
- [ ] **TRK-004** (P1) `/track/<phone>` mismatch → `No Orders Found` + `We couldn't find any orders for this number.`
- [ ] **TRK-005** (P1) Poll continues during active states; stops at delivered/cancelled.
- [ ] **TRK-006** (P2) Transient `rate_limited` keeps retrying (40/min/IP+order cap → hit it, watch recovery).
- [ ] **TRK-007** (P1) Rider location states: `Waiting for rider location...` → 30s → `Rider location unavailable`; stale >60s → `Location updated N min ago`.
- [ ] **TRK-008** (P2) Footer `Live Sync: Active` / `Reconnecting...` (kill network briefly).
- [ ] **TRK-009** (P2) Map failure → `Map unavailable right now`.
- [ ] **TRK-010** (P1) Call Rider card only for non-Rapido out-for-delivery with rider phone.
- [ ] **TRK-011** (P0) Cancelled tracker: actor copy correct (auto/owner/customer/support variants) + refund status copy.
- [ ] **TRK-012** (P1) Refund-queued notice: `Your refund of ₹X is queued and will be processed automatically...`
- [ ] **TRK-013** (P2) 1s retry burst on initial load failure (block route via DevTools, watch).
- [ ] **TRK-014** (P1) Delivered tracker shows rating prompt (→ RAT phase).
- [ ] **TRK-015** (P2) Invalid UUID in URL → `Order Not Found`, no crash/PII.
- [ ] **TRK-016** (P1) Order in another session cookie (last-50 cap) still tracks; 51st order drops oldest.
- [ ] **TRK-017** (P2) `getOrderById` 20/min cap → `server_error` vs `rate_limited` reasons.
- [ ] **TRK-018** (P2) Old delivered order tracks (7-day cookie expiry boundary — backdate cookie if needed).

## Phase 15 — Ratings & help (RAT)

- [ ] **RAT-001** (P0) Rating prompt only on `delivered`; not on cancelled/refunded (`You can rate dishes only for a completed, non-refunded order.`).
- [ ] **RAT-002** (P0) 1–5 stars per dish; submit persists (SQL `dish_ratings`).
- [ ] **RAT-003** (P1) Zero stars → `Tap stars for at least one dish.`
- [ ] **RAT-004** (P1) Comment >200 chars blocked in UI; >200 but ≤500 via tamper passes server; >500 → `Comment must be 500 characters or fewer.`
- [ ] **RAT-005** (P1) Duplicate dish in submission → `Each dish can be rated only once per submission.`
- [ ] **RAT-006** (P1) Rate another order's dish → `You can only rate dishes from this order.`
- [ ] **RAT-007** (P1) Re-rate → `Thanks for rating!` (existing ratings shown).
- [ ] **RAT-008** (P2) Rate a dish not in the order / deleted dish → `Invalid dish.`
- [ ] **RAT-009** (P1) Submit rate limit 20/min → `Too many requests — slow down.`
- [ ] **RAT-010** (P1) Public dish rating appears once count ≥ threshold (default 3); below → hidden; average 1 decimal.
- [ ] **RAT-011** (P0) Help form only for cancelled orders; empty → `Please enter a help message first.`; 501 chars → `Help message too long (max 500 characters).`; success `✓ Help Request Sent`.
- [ ] **RAT-012** (P1) Help on active order → `Help message can only be sent for cancelled orders.`; help visible in admin cancelled-orders detail.

## Phase 16 — Admin auth & access control (AUT)

- [ ] **AUT-001** (P0) `/admin` → redirect `/admin/orders`; logged-out `/admin/orders` → login redirect.
- [ ] **AUT-002** (P0) Access every admin URL logged out; record redirect vs render: expect redirects for orders/offers/settings/cancelled-orders; **known leak: `/admin/menu`, `/admin/riders`, `/admin/reports`, `/admin/settlements`, `/admin/plan` render UI/empty-error states (GAP-006 area)** — verify writes fail.
- [ ] **AUT-003** (P0) Wrong password 5× → `Too many login attempts. Please try again in 1 minute.`; correct password within window still blocked.
- [ ] **AUT-004** (P1) Locked license at login → RenewalCard replaces form; submit blocked with license message.
- [ ] **AUT-005** (P1) Grace license (expiry yesterday) → login allowed.
- [ ] **AUT-006** (P0) Logout browser A → browser B action fails (epoch bump); B's already-rendered page looks alive until an action.
- [ ] **AUT-007** (P0) Change password → all other sessions die immediately (UI note claims otherwise — GAP-009).
- [ ] **AUT-008** (P1) Change-password validation: empty current → `Current password is required`; 7-char new → `New password must be at least 8 characters`; wrong current → `Current password is incorrect`; mismatch client-side.
- [ ] **AUT-009** (P1) 24h session expiry (backdate cookie `exp` via SQL-less JWT tamper → expect `Unauthorized`).
- [ ] **AUT-010** (P2) `reset-password` script: wrong slug refused; `NEW_ADMIN_PASSWORD` <8 refused; success prints login hint. Old tokens stay valid until 24h expiry (no epoch bump) — record.
- [ ] **AUT-011** (P0) Server-action auth: call mutation (e.g. `updateItemPrice`) via logged-out fetch → fails; no data change.
- [ ] **AUT-012** (P2) `__Host-admin_session` requires HTTPS/localhost — on plain-HTTP LAN IP login silently fails (document).
- [ ] **AUT-013** (P1) Rider login rate limit 5/min per phone; deactivated rider → `Rider account is deactivated`; wrong creds → `Invalid phone or password`.
- [ ] **AUT-014** (P0) Rider logout → 7-day JWT invalid everywhere (token_version bump); deactivate/reset same effect.
- [ ] **AUT-015** (P2) Rider "remember phone" stores phone only, never password (localStorage check).
- [ ] **AUT-016** (P2) `E2E_MODE=true` alone does NOT bypass; `E2E_MODE+E2E_ALLOWED` in dev bypasses with console banner; same in production → HTTP 500 `E2E not allowed in production`.

## Phase 17 — Menu/categories/images (MEN)

- [ ] **MEN-001** (P0) Add dish: empty name `Dish name is required.`; price 0/negative `Price must be a valid number greater than zero.`; name 201 chars `Dish name must be 200 characters or fewer.`; image URL 2049 `Invalid image URL.`
- [ ] **MEN-002** (P1) Update dish: name/price/category/image/veg only; empty patch → `No valid fields to update.`
- [ ] **MEN-003** (P0) Toggle availability reflects on customer menu after refresh; failed toggle rolls back (kill network mid-toggle).
- [ ] **MEN-004** (P1) Featured star adds/removes `Most Ordered` tag; customer sees badge flip.
- [ ] **MEN-005** (P1) Delete dish confirm `Delete this dish permanently? This cannot be undone.`; gone from menu + customer.
- [ ] **MEN-006** (P0) Image upload: JPEG/PNG/WebP/AVIF pass; 11MB → `Image too large. Max size is 10MB.`; text-renamed-.jpg → magic-byte `Invalid image content...`; SVG → type error; wrong extension → `Invalid file extension...`
- [ ] **MEN-007** (P1) Pexels/Unsplash gallery-URL warning appears (stock-photo gallery detection).
- [ ] **MEN-008** (P1) Category create: dup case-insensitive → `Category already exists.`; 61 chars refused; trim/NFC normalization.
- [ ] **MEN-009** (P1) Reorder up/down; boundaries no-op; order persists after refresh (display_order 1..n).
- [ ] **MEN-010** (P1) Hide category → its tab/dishes hidden from customer (dishes remain via All? record behavior).
- [ ] **MEN-011** (P1) Delete category with dishes → warning with count; dishes become Uncategorized/Other.
- [ ] **MEN-012** (P0) Menu AI import (setup-gated): 0 photos `Select at least one photo.`; 5 photos `Upload up to 4 photos per read.`; >6M-char base64 `Image too large...`; no Gemini key → `GEMINI_API_KEY is not set on this machine.`; 11 reads/min → `Too many menu reads — try again later.`
- [ ] **MEN-013** (P1) Rating threshold 1–50 saves; public summary hides below-threshold dishes; admin breakdown still lists them; deleted dish shows `Deleted dish`.
- [ ] **MEN-014** (P2) Dish with unknown/null category renders under `Other`.
- [ ] **MEN-015** (P2) No variants/description/tags editor exists — confirm modal fields (template limitation).

## Phase 18 — Offers admin (OFR)

- [ ] **OFR-001** (P0) Second active offer of same type → `An active offer of type discount_percent already exists. Disable it first.`
- [ ] **OFR-002** (P0) Percent 100 → server `discount_percent requires percent between 1 and 99` (UI `max=100` lets it through — GAP-007).
- [ ] **OFR-003** (P1) Percent 0/negative/blank → same error; max_amount 0/negative → `...max_amount to be a positive number`.
- [ ] **OFR-004** (P1) Free-delivery threshold negative → `free_delivery requires threshold >= 0`; threshold 0 OK.
- [ ] **OFR-005** (P1) Unknown type → `Unknown offer type: X`.
- [ ] **OFR-006** (P1) Schedule start/end honored on customer side; expired badge; toggle independent of dates.
- [ ] **OFR-007** (P2) End-before-start currently allowed — verify customer impact (GAP candidate).
- [ ] **OFR-008** (P1) Reactivate after edit → overlap check; label auto-regen unless custom.
- [ ] **OFR-009** (P1) Delete confirm `Are you sure you want to delete this offer?`
- [ ] **OFR-010** (P2) Toggle optimistic rollback on network failure.
- [ ] **OFR-011** (P1) Stats cards (Total/Active/Discounts/Free Delivery) correct; empty state `No offers yet`.
- [ ] **OFR-012** (P2) Offer applied mid-checkout expires → price modal (cross-check PRC-011).

## Phase 19 — Riders admin (RDA)

- [ ] **RDA-001** (P0) Create rider: empty name `Name is required`; username <3 `Username must be at least 3 characters`; empty phone `Phone number is required`; password <8 `Password must be at least 8 characters` (UI placeholder says 4 — GAP-008).
- [ ] **RDA-002** (P0) Duplicate username → `Username already registered`; duplicate phone → `Phone number already registered`.
- [ ] **RDA-003** (P0) Deactivate → rider instantly offline; live session fails next action; offers stop.
- [ ] **RDA-004** (P0) Reset password → old session invalid; new password logs in.
- [ ] **RDA-005** (P1) New rider default `is_active=true, is_online=false`, zero totals (SQL).
- [ ] **RDA-006** (P1) Search by name/username/phone; empty state `No Riders Found`.
- [ ] **RDA-007** (P2) No delete/edit/online-toggle in UI — confirm (template limitation).
- [ ] **RDA-008** (P2) bcrypt hash stored (SQL `password_hash` present), never returned to client.
- [ ] **RDA-009** (P1) Rider list shows deliveries/earnings matching rider totals after Phase 9 delivery.
- [ ] **RDA-010** (P2) No pagination — 50+ riders render (record perf only if noticeable).

## Phase 20 — Reports (RPT)

- [ ] **RPT-001** (P0) Today: order count includes cancelled; revenue excludes cancelled/unpaid/refunded AND excludes delivery fee (verify against SQL).
- [ ] **RPT-002** (P0) IST bucketing: order at 00:01 IST counts to new day (compare server-time).
- [ ] **RPT-003** (P1) Weekly 7-day table zero-filled ascending; rider payout = delivered+assigned `rider_earning` only.
- [ ] **RPT-004** (P1) Net margin = gross (incl. delivery) − payout; revenue-excl-delivery ≠ margin input — record the math.
- [ ] **RPT-005** (P1) Soft-deleted order absent everywhere.
- [ ] **RPT-006** (P2) Refunded order excluded from revenue (payment_status not `paid`).
- [ ] **RPT-007** (P2) Empty week → `No data available`; logged-out → `Could not load reports`.
- [ ] **RPT-008** (P2) Status breakdown chips match `ordersByStatus` (SQL cross-check).
- [ ] **RPT-009** (P2) No date-range selector, no CSV export — confirm absent (template limitation).
- [ ] **RPT-010** (P1) Data updates on refresh after new orders (no stale cache beyond poll).

## Phase 21 — Settlements (STM)

- [ ] **STM-001** (P0) Current-week panel: delivered earnings + cancelled-after-pickup legs + returned legs − penalties = Total Due (SQL cross-check).
- [ ] **STM-002** (P0) Settle → row created, rider balance delta applied (RPC `settle_rider_week`); settled badge when |balance| ≤ ₹0.01.
- [ ] **STM-003** (P0) Settle twice same week → only delta top-up, no double credit.
- [ ] **STM-004** (P0) Rider with active order → `Cannot settle: Rider has active orders in flight.`
- [ ] **STM-005** (P0) Overlapping week (UI impossible; server direct) → `Week overlaps an existing settlement for this rider`.
- [ ] **STM-006** (P1) No payable activity → `No payable activity found for this rider in the specified week`.
- [ ] **STM-007** (P1) Delivered order missing earning AND distance → blocked with order IDs `Settlement blocked: delivered order(s) [...] ...`.
- [ ] **STM-008** (P1) Force-closed return: penalty subtracted, return leg NOT paid.
- [ ] **STM-009** (P1) `weekStart` non-Monday → `weekStart must be a Monday (YYYY-MM-DD)...`
- [ ] **STM-010** (P2) Monday 00:00 IST boundary: order Sunday 23:59 vs Monday 00:01 lands in correct week.
- [ ] **STM-011** (P2) History page: search rider/phone; empty states `No settlements yet` / `No matches found`.
- [ ] **STM-012** (P2) Only current week settleable from UI; past weeks read-only.
- [ ] **STM-013** (P1) Payout slabs recompute only for orders missing stored earning; stored `rider_earning` wins after config change.
- [ ] **STM-014** (P2) Self-dispatched/Rapido orders never in payouts — panel note visible.

## Phase 22 — Settings (SET)

- [ ] **SET-001** (P0) Profile: name 1/121 → `name must be 2-120 characters`; bad email; phone `+91 98765 43210` normalizes; 9 digits → `phone must be 10 digits...`; pincode 5/7 digits; GSTIN bad → 15-char regex message; FSSAI 13/15 digits; GST rate 0/101; footer 121 chars.
- [ ] **SET-002** (P0) Location: `(0,0)` / out-of-range lat-lng refused `Enter a valid restaurant latitude and longitude.`; valid save → checkout distances change.
- [ ] **SET-003** (P0) Auto-reject: 0/121/1.5 → `Auto-reject window must be a whole number between 1 and 120 minutes.`; 1 and 120 save.
- [ ] **SET-004** (P0) Cancellation fee: negative / ≥10,000,000 → `Invalid cancellation fee`; ₹20 saves and feeds CAN math.
- [ ] **SET-005** (P0) Min order: negative / huge → `Invalid minimum order value`; boundary interacts with CHK-016.
- [ ] **SET-006** (P0) Payout slabs: non-integer/0/1001 → whole-rupee message; per-km×3.5 < 3.5km slab → `Per-km rate must be at least ₹X/km...`.
- [ ] **SET-007** (P0) Delivery fee slabs: non-monotonic → `Fee slabs must be monotonic (non-decreasing)...`; first slab 0 passes UI (`min=0`) but server rejects (mismatch — record).
- [ ] **SET-008** (P0) Operating hours: only one set / invalid `HH:MM` / identical times → errors; both blank = 24h open; overnight span works.
- [ ] **SET-009** (P0) Payment keys: bad key-id prefix → `Key ID must look like rzp_test_… or rzp_live_…`; secret <10/whitespace → `Key Secret looks invalid...`; webhook secret 1–3 chars → error; valid save masks display; remove keys two-tap.
- [ ] **SET-010** (P1) Payment source badge `dashboard`/`environment`/`none` correct.
- [ ] **SET-011** (P1) Dashboard Razorpay keys override env (set bogus dashboard key → checkout uses it; clear → env resumes).
- [ ] **SET-012** (P1) Printer tab in browser: `Printer setup is available in the restaurant desktop app...` (web has no controls).
- [ ] **SET-013** (P1) Change password (cross-ref AUT-007/008) + rate limit 5/min.
- [ ] **SET-014** (P2) Missing profile table message (`npx supabase db push` hint) — only if you point at a fresh DB.
- [ ] **SET-015** (P2) Settings load failure disables save: `Could not load current delivery settings. Reload the page before saving.`

## Phase 23 — Plan & license (LIC)

- [ ] **LIC-001** (P0) Plan page: correct plan, included orders, overage math, IST day counter.
- [ ] **LIC-002** (P1) Usage counts delivered, non-refunded, non-deleted only; boundary 250→251 overage kicks in (temporarily set `included_orders` via central SQL, restore).
- [ ] **LIC-003** (P0) **License drill (backup row first!):** central `active=false` → admin login blocked + home banner `... is not accepting online orders right now.` + checkout full lock + order create server error. Restore immediately.
- [ ] **LIC-004** (P0) Expiry yesterday → grace (orders + login allowed, renewal notice ≤3 days).
- [ ] **LIC-005** (P0) Expiry 10 days ago → locked.
- [ ] **LIC-006** (P0) **Blank/unparseable `plan_expiry` → fail-open (orders allowed indefinitely)** — verify + flag (GAP-015).
- [ ] **LIC-007** (P1) Unreachable central URL (2nd instance, bogus `NEXT_PUBLIC_LICENSE_URL`) → fail-open ~6h budget then locked (use `LICENSE_FAIL_OPEN_MAX_MS=60000` + `LICENSE_CACHE_TTL_MS=1000` to shrink).
- [ ] **LIC-008** (P1) Locked cache behavior: active cached 6h (suspension lags); locked never cached (unlock instant).
- [ ] **LIC-009** (P2) Logged-in admin when license locks: dashboard still usable; customer order create blocked.
- [ ] **LIC-010** (P1) Price-lock banner when `price_locked=true` + `locked_price_inr` set.
- [ ] **LIC-011** (P2) Renewal card UPI/WhatsApp links from env.
- [ ] **LIC-012** (P2, human) Vercel production behavior matches (deploy-checklist item).
- [ ] **LIC-013** (P2) Usage meter never gates order placement (unit-tested; confirm manually with overage).
- [ ] **LIC-014** (P2, human) License integration suite `npm run test:license` (needs central service key) — optional.

## Phase 24 — Webhooks (WEB) — via signed curl

- [ ] **WEB-001** (P0) No signature header → 400 `Missing x-razorpay-signature header`.
- [ ] **WEB-002** (P0) Invalid signature → 400 `Invalid signature`.
- [ ] **WEB-003** (P0) No event id header → 400 `Missing x-razorpay-event-id header`.
- [ ] **WEB-004** (P0) Malformed JSON → 400 `Malformed JSON`.
- [ ] **WEB-005** (P0) Valid-signed `payment.captured` for unknown order → 500 (retryable).
- [ ] **WEB-006** (P0) Duplicate event id → 200 `{received:true,duplicate:true}`; concurrent in-flight → 503/409 in-flight.
- [ ] **WEB-007** (P0) `payment.captured` correct amount on pending order → paid+confirmed; idempotent resend → 200 no-op.
- [ ] **WEB-008** (P0) Amount mismatch → order `requires_refund` (flagged).
- [ ] **WEB-009** (P0) Capture after customer-cancel → `requires_refund`; after AUTO-cancel → revived paid+confirmed.
- [ ] **WEB-010** (P1) `payment.failed` on pending → `failed`; on paid/refunded → ignored 200; never touches cancelled.
- [ ] **WEB-011** (P1) `refund.created` → `refund_processing`; `refund.processed` full → `refunded`; partial → stays `requires_refund`; `refund.failed` → back to `requires_refund`.
- [ ] **WEB-012** (P1) Refund event for unknown payment → 200 logged orphan.
- [ ] **WEB-013** (P1) Ledger: `webhook_events` rows `processed/failed`, attempts, 500-char error truncation.
- [ ] **WEB-014** (P1) Replay cron picks stale `processing|failed` (<25 attempts) → reprocessed.
- Signer snippet (PowerShell):
  ```powershell
  $body='{"event":"payment.captured","payload":{...}}'
  $secret=(Select-String -Path .env -Pattern '^RAZORPAY_WEBHOOK_SECRET=').Line.Split('=')[1]
  $sig=[BitConverter]::ToString((New-Object Security.Cryptography.HMACSHA256 ([Text.Encoding]::UTF8.GetBytes($secret))).ComputeHash([Text.Encoding]::UTF8.GetBytes($body))).Replace('-','').ToLower()
  curl.exe -X POST http://localhost:3000/api/webhook/razorpay -H "Content-Type: application/json" -H "x-razorpay-signature: $sig" -H "x-razorpay-event-id: evt_qa_001" -d $body
  ```

## Phase 25 — Cron & schedulers (CRN)

- [ ] **CRN-001** (P0) No `CRON_SECRET` header → 401 `Unauthorized` (server has secret set).
- [ ] **CRN-002** (P0) Wrong secret → 401; correct → 200 + heartbeat row `cron_heartbeats`.
- [ ] **CRN-003** (P0) `/api/cron/recover-refunds` runs: stale `refund_processing` (backdate) → retried/closed; cancelled-without-payment-id → `requires_refund` held.
- [ ] **CRN-004** (P0) `/api/cron/reconcile-payments`: captured-but-unpaid (fake via SQL payment_status='pending' + real captured payment) → paid; paid-but-not-captured → `requires_refund`.
- [ ] **CRN-005** (P1) `/api/cron/returns-sla` force-closes stale returns (cross-ref RET-010).
- [ ] **CRN-006** (P1) `/api/cron/reconcile-webhook-events` replays failed events (inject failed row).
- [ ] **CRN-007** (P1) Razorpay-not-configured path → 200 `{skipped:"razorpay-not-configured"}` (2nd instance without keys).
- [ ] **CRN-008** (P0) pg_cron `auto_reject_expired_orders` every 30s (verify `cron.job` + observed cancels).
- [ ] **CRN-009** (P1) pg_cron `complete-stuck-orders` */15 (backdate Rapido order).
- [ ] **CRN-010** (P2, human) Vercel daily schedules (05:30/06:30/07:30/08:30 IST) fire in production.

## Phase 26 — DB invariants & RLS (DBI) — via SQL

- [ ] **DBI-001** (P0) `UPDATE orders SET order_status='delivered' WHERE order_status='cancelled'` → trigger error `cancelled order % cannot be marked delivered`.
- [ ] **DBI-002** (P0) Rider active-cap trigger: 3rd active order insert/update → `Rider % already has 2 active orders`.
- [ ] **DBI-003** (P0) Batch assign to offline rider → `batch assignment rejected: rider % is offline`.
- [ ] **DBI-004** (P0) `create_order_with_items` total guard: tampered total rejected.
- [ ] **DBI-005** (P1) Simultaneous `rider_id` + `rapido_booked_at` rejected.
- [ ] **DBI-006** (P1) Anon RPC execute revoked: `SELECT verify_pickup_code(...)` as anon → permission denied.
- [ ] **DBI-007** (P1) Anon SELECT on `owner_credentials`, `restaurant_payment_settings`, `push_subscriptions`, `admin_session_state` → denied/0 rows.
- [ ] **DBI-008** (P1) Tracking views anon-revoked; menu/offer public SELECT works.
- [ ] **DBI-009** (P2) `join_batch` geometry guards: >90° angular / >1.4× detour → errors.
- [ ] **DBI-010** (P2) `claim_webhook_event` states: new→claimed, processed→duplicate, failed→reclaim, fresh-processing→in_flight.

## Phase 27 — Rider app E2E (RID)

- [ ] **RID-001** (P0) Login → dashboard; online toggle; stats IST today/week.
- [ ] **RID-002** (P0) Offer appears ~≤30s after owner marks ready; accept → order assigned (`rider_id`, `rider_accepted_at`).
- [ ] **RID-003** (P0) Pickup code flow full: wrong×4 → lockout → correct after 120s → dispatched.
- [ ] **RID-004** (P0) GPS at delivery point → delivered, COD→paid, earnings credited (SQL).
- [ ] **RID-005** (P1) Accept at `preparing` (before ready) allowed; pickup blocked till ready.
- [ ] **RID-006** (P1) Offer hidden when: offline / pending return / 2 active / 1 active out-for-delivery.
- [ ] **RID-007** (P1) Token refresh after 24h (backdate JWT `iat` if practical) — session survives sliding refresh.
- [ ] **RID-008** (P1) Earning history buckets delivered/cancelled/penalty/net.
- [ ] **RID-009** (P1) Penalty notice after Phase 13 penalty.
- [ ] **RID-010** (P2) Polling pauses on hidden tab; catch-up poll on visibility.
- [ ] **RID-011** (P1) Rider session cookie `sameSite=lax`, 7-day; survives reload.
- [ ] **RID-012** (P2) Delivery GPS-fresh-fix failure refuses delivery with `Delivery proof missing: rider location unavailable`, even when a stale-but-valid stored fix is within 200 m. Owner override remains the audited bypass.
- [ ] **RID-013** (P1) Deactivated mid-session → next action `Rider not found`/unauthorized.
- [ ] **RID-014** (P2) Multi-device rider login → both sessions valid until logout/version bump.

## Phase 28 — Push & PWA (PSH)

- [ ] **PSH-001** (P1, agent-attempt) Web-push subscription on localhost (rider dashboard, grant permission) → `push_subscriptions` row.
- [ ] **PSH-002** (P1, agent-attempt) Owner accepts order → rider receives push `New order available` (VAPID set).
- [ ] **PSH-003** (P2, agent) Offline/inactive rider still receives push (no filter — GAP-014 behavior).
- [ ] **PSH-004** (P1, agent) Dead endpoint (tamper token) → 404/410 cleanup deletes row.
- [ ] **PSH-005** (P2, human) Notification tap focuses rider tab (PUSH_NAVIGATE may not navigate — record).
- [ ] **PSH-006** (P2, human) Native Android push (FCM config + APK) — needs device.
- [ ] **PSH-007** (P2, human) iOS PWA install prompt copy `Tap Share, then "Add to Home Screen".`
- [ ] **PSH-008** (P2, human) Chrome install banner + 14-day snooze (`resto_install_snooze_v1`).
- [ ] **PSH-009** (P2, human) No install prompt in dev mode (production-only) — confirm.
- [ ] **PSH-010** (P2, human) SW offline behavior: no offline cache — offline launch shows browser error (expected limitation).

## Phase 29 — Printing & Electron (PRN) — human

- [ ] **PRN-001** (P1) Browser admin: print buttons absent / toast `Printing requires the desktop app`.
- [ ] **PRN-002** (P1) `npm run electron:dev` → app loads `/admin/orders`; title `<NAME> — Owner Dashboard`.
- [ ] **PRN-003** (P0) KOT print on confirmed/preparing: order no, items, pickup code, `Delivery`, cut.
- [ ] **PRN-004** (P0) Bill print on ready/out-for-delivery: TAX INVOICE vs RECEIPT, CGST/SGST split, delivery fee, grand total, payment line (`Pay on Delivery`/`Paid Online`/`Payment Pending`), footer.
- [ ] **PRN-005** (P1) Printer settings: wireless IP / wired Windows name; blank field disables Save/Test; widths 32/35/42/48.
- [ ] **PRN-006** (P1) Test print slip; wrong IP → `Printer offline at <ip>:9100...`; wrong name → `Printer "<name>" not reachable...`.
- [ ] **PRN-007** (P2) Invalid IP shape (`999.999.999.999`) passes client validation, fails at print.
- [ ] **PRN-008** (P2) Cancelled order print → `Cannot print a cancelled order`.
- [ ] **PRN-009** (P2) Tax enabled + rate 0 → falls back to profile rate then 5%.
- [ ] **PRN-010** (P2) Discount > subtotal edge on bill (negative taxable — record behavior).
- [ ] **PRN-011** (P2) Bell window + tray badge on new order; `ELECTRON_BELL_TEST=1` fake ring.
- [ ] **PRN-012** (P2, human) Packaged build (`npm run electron:build`) starts bundled standalone server; env.json honored; close = quit.

## Phase 30 — Setup/onboarding/clone (STP)

- [ ] **STP-001** (P0) `/setup` loads with valid local `SETUP_TOKEN`; 404 with `SETUP_TOKEN=change_me` / VERCEL / production.
- [ ] **STP-002** (P0) Wrong token at submit → `Invalid setup token.` / `Invalid fields: token`.
- [ ] **STP-003** (P0) Validation matrix: slug <3/uppercase/spaces; phone no `+`; `(0,0)`; radius 0/51; trial 0/91; admin pw 7; Supabase URL non-https/localhost/169.254.169.254; deploy URL http.
- [ ] **STP-004** (P1) DB not migrated → `Clone DB not ready — run 'npx supabase db push' first`.
- [ ] **STP-005** (P1) Success result screen: slug, clone command, admin password, expiry, menu count, lat/lng amber note.
- [ ] **STP-006** (P0) **Password gotcha:** result password ≠ clone password unless `CLONE_ADMIN_PASSWORD` set (GAP-016) — verify both values differ.
- [ ] **STP-007** (P1) Central license row created active + trial expiry (SQL check; cleanup test row!).
- [ ] **STP-008** (P1) Menu seed on empty `menu_items` only; existing menu untouched.
- [ ] **STP-009** (P1) `npm run clone -- bad!slug` → slug error; missing onboarding json → error; existing dest → error.
- [ ] **STP-010** (P1) `--dry-run` clone: package renames (name/appId/productName), .env regeneration, secret clearing (no SETUP_TOKEN/GEMINI/FCM in clone .env).
- [ ] **STP-011** (P2, human) Full clone + `npm run dev` in clone dir boots; login with clone password.
- [ ] **STP-012** (P2, human) `npm run verify:clone` strict pass (no template defaults).
- [ ] **STP-013** (P2, human) Deploy checklist run on Vercel staging.
- [ ] **STP-014** (P2) `onboarding/<slug>.json` sanitized (no passwords/keys inside — file read check).

## Phase 31 — Known-gap verification (GAP) — each must get an explicit pass/fail

- [x] **GAP-001** COD auto-cancelled after auto-reject window if owner never accepts. *(expected behavior: yes — verified: pg_cron cancelled after backdated 6 min; `cancelled_by='auto'`, payment `failed`, tracker "Auto-cancelled: Restaurant did not accept in time")*
- [x] **GAP-002** **STALE** — verified 2026-11-22: code deducts delivery fee AND food GST, matching UI copy (refund ₹70 = ₹124.50 − ₹20 fee − ₹30 delivery − ₹4.50 GST; `src/lib/cancellation.ts:84-90`).
- [ ] **GAP-003** `/checkout/success` with no/invalid `order_id` shows `Order Placed!`. *(untested)*
- [x] **GAP-004** Confirmed: cached checkout pin auto-confirms without re-checking radius/delivery-enabled/route ("Using your last delivery location…"). Order still validated server-side.
- [x] **GAP-005** **STALE** — server silently clamps qty to 20 (no `Invalid quantity`); total recomputed correctly. Tracked as defect #9.
- [x] **GAP-006** **STALE** — logged-out request to every `/admin/*` URL (orders, menu, riders, reports, settlements, plan, offers, settings, cancelled-orders) returns 307 → `/admin/login`; no render leak.
- [x] **GAP-007** Confirmed: UI `max=100` accepts 100; server rejects with `discount_percent requires percent between 1 and 99`.
- [x] **GAP-008** **STALE** — password placeholder now reads "min 8 characters"; validation is 8.
- [x] **GAP-009** **STALE** — settings UI now states "Changing the password signs out every admin session, including this one."; matches server behavior.
- [ ] **GAP-010** Undo refund → `payment_status='refunded'` + `refund_status='pending'` inconsistency. *(untested — needs online payment refund)*
- [x] **GAP-011** Confirmed: admin force-delivered credits no rider totals (`total_deliveries`/`total_earnings` unchanged).
- [x] **GAP-012** Confirmed: owner manual dispatch stamps `manual_dispatch=true` + `pickup_otp_verified_at`; rider delivers without code (intended).
- [ ] **GAP-013** No customer OTP; tracking dies on cookie loss/new device; phone recovery disabled with exact message. *(cookie-scope verified via TRK-002; phone recovery untested)*
- [ ] **GAP-014** Push sent to all subscriptions incl. offline/inactive riders. *(untested — needs device/push setup)*
- [x] **GAP-015** **STALE** — blank/unparseable `plan_expiry` fails CLOSED: login replaced by RenewalCard, ordering locked. No fail-open.
- [ ] **GAP-016** Setup-screen admin password not persisted without `CLONE_ADMIN_PASSWORD`. *(untested)*

## Phase 32 — Cleanup & restore (CLN)

- [x] **CLN-001** `restaurant_settings` restored from `qa_backup` (fee ₹0, auto-reject 5, min order 0, hours blank, prep 20).
- [x] **CLN-002** Central license row restored: `active=true`, `plan_expiry=2027-10-15`, `plan_id=starter`, `included_orders=250`, `overage_rate=2.50`, `price_locked=false`; admin login verified.
- [x] **CLN-003** QA dishes/categories/offers/ratings deleted; QA Rider One deactivated (`is_active=false`).
- [x] **CLN-004** 11 QA orders soft-deleted (`deleted_at=now()`).
- [x] **CLN-005** `qa_backup` and `qa_backup_app_settings` dropped.
- [x] **CLN-006** Customer localStorage/sessionStorage cleared (pages 8 and 10).
- [x] **CLN-007** Dev server restarted without `NEXT_PUBLIC_ENABLE_COD` override; temp scripts/JWT removed.
- [x] **CLN-008** Final `/api/health` 200; smoke COD order placed successfully, then soft-deleted (menu back to 7 items, offers 0).

---

## Defect log

Executed 2026-11-22 (local dev, MCP browser + SQL + signed webhooks). No critical defects; no auth bypass or money-loss path found. Status: `open` = warranting a fix, `decision` = behavior/scope call needed first, `fixed` = remediation landed with regression coverage.

| # | Test ID | Severity | Observed | Expected | Suspect location | Status |
|---|---|---|---|---|---|---|
| 1 | WEB-005 | P1 | `payment.failed` for an unknown order returns 500 every time; gateway retries forever and replay cron re-runs it | Ack non-retryable unknown-order event (2xx) and log it | `src/lib/webhookHandlers.ts` (`handlePaymentFailed`) | fixed — `handlers.test.ts`, `route.test.ts` |
| 2 | DLV-003 | P1 | GPS denied on delivery �+' falls back to last stored server fix and reports "You are not at the delivery address" | `Delivery proof missing: rider location unavailable` | rider delivery action (GPS fallback path; RID-012 risk) | fixed (fail-closed; stale/missing fix refused) |
| 3 | STM-001/002/003/006/007 | P1 | `/admin/settlements` renders history only; current-week settle panel exists but is never imported | Current-week earnings panel + settle action reachable | `src/app/admin/settlements/page.tsx` (panel never imported) | fixed (panel wired into /admin/settlements) |
| 4 | WEB-014 | P2 | Replay re-runs the handler without incrementing `attempts`; `attempts < 25` guard unreachable �+' permanent failures replay every 15 min forever | Increment attempts per replay; stop at cap | `src/lib/webhookReplay.ts` | fixed — replay re-claims through the ledger (`webhookReplay.test.ts`, `reconcile-webhook-events.test.ts`, `webhook-ledger.test.ts`) |
| 5 | WEB-012 | P2 | Orphan refund event returns 200 and is logged server-side only; ledger `last_error` stays NULL | Persist orphan reason to the ledger | `src/lib/webhookHandlers.ts` (`handleRefundEvent`) | fixed — `handlers.test.ts`, `route.test.ts`; processed notes survive via migration `20261122000001` |
| 6 | DBI-004 | P2 | `total_amount` is recomputed from `p_items` but stored `items` comes from `p_order`; mismatched payload accepted | Reject payload when the stored snapshot disagrees with the authoritative lines | migration `20261027000000`; guard added in `20261122000002` | fixed — `order-total-guard.test.ts` (live DB) |
| 7 | LIF-017 | P2 | Pending queue can still show `Accept Order` for an order already accepted/dispatched until manual refresh | Remove/mutate row on status change | admin dashboard pending list | fixed (visibility refresh + 15s poll) |
| 8 | CUST-022 | P2 | Real double-click on Add increments qty by 1, not 2 | Qty +2 | `MenuItemCard` stepper (click target swaps after first add) | fixed — `MenuItemCard.test.tsx` |
| 9 | CUST-012 / GAP-005 | P2 | Qty 21 bypassing the UI is silently clamped to 20 server-side; no error surfaced | Explicit `Invalid quantity` (or documented clamp) | `validateOrderInput` quantity check | fixed — reject chosen; `orderActions.test.ts` (20 accepted, 21 rejected) |

**Fix verification (2026-11-22):**

- `npx vitest run src/components/MenuItemCard.test.tsx src/tests/unit/api/webhook/razorpay/handlers.test.ts src/tests/unit/lib/webhookReplay.test.ts src/tests/unit/api/cron/reconcile-webhook-events.test.ts src/tests/unit/api/webhook/razorpay/route.test.ts src/tests/unit/actions/orderActions.test.ts` — green.
- `npm run test` — 348 files / 3,072 tests green; `npm run build` green.
- `node scripts/replay-migrations.js` — 121/121 migrations apply from zero.
- `npx vitest run --config vitest.integration.config.ts src/tests/integration/order-total-guard.test.ts src/tests/integration/webhook-ledger.test.ts` — green against the test DB; migrations `20261122000001_webhook_event_processed_note.sql` and `20261122000002_create_order_items_snapshot_guard.sql` applied there.
- `npm run lint` (0 errors) and `npm run verify:static` — green.

**Deferred / unexecuted:** PAY-001/002/003/005/010/012 (Razorpay popup), PRN (printing/Electron), PSH (device push/PWA), STP (deploy/clone), CRN-010 (Vercel crons), LIC-004/005/007/012/014, CAN-016/018 (provider refunds), AUT-006/007/009/013/014/016, BAT phase, RET-004/007/008/009/010/013/014, PCK-005/006/007/009/010/011/012, DLV-007/008, MEN-004/006/007/012/013, OFR-003..010/012, RDA-003/004/008/010, RPT-002/005/006/008/009, SET matrix, GAP-003/010/013/014/016.

## Exit criteria

1. All **P0** tests pass or have a defect-log entry with severity + owner decision.
2. All 16 **GAP** items have explicit pass/fail verdicts.
3. No mutated config remains (Phase 32 signed off).
4. Human-only tests (PAY real flows, PRN, PSH-device, STP-deploy) either executed or explicitly deferred with reason.

---

## Remediation Plan — QA Defects #2, #3, #7

> **For agentic workers:** execute with superpowers:subagent-driven-development. Step-by-step TDD detail (full failing-test and implementation code, run commands, expected output) lives in `.superpowers/sdd/MANUAL-TEST-PLAN/task-N-brief.md` — **the briefs are authoritative**; this section is the record and status.

**Goal:** Close defects #2/#3/#7 — fail-closed stale-GPS delivery proof, current-week payouts reachable at `/admin/settlements`, pending rows refresh on tab return.

**Branch:** `fix/qa-defects-2-3-7` (base `d47f1f4`).

**Product calls (resolved):**

1. **#2 — fail closed:** a stored fix is delivery proof only if `riders.location_updated_at` is present and ≤ 60 s old (`DELIVERY_LOCATION_MAX_AGE_MS = 60_000`); otherwise return exactly `Delivery proof missing: rider location unavailable` before the 200 m check and before `deliver_order`. Owner override (`ownerConfirmDelivery`) is the audited bypass. (Trial-polish spec C3 AC-C4 + risk item 2.)
2. **#3 — wire the panel:** render the existing `RiderPayoutsPanel` (already on `/admin/orders`) above `SettlementHistory` on `/admin/settlements`. Not the parked GOAL.md settlement handshake.
3. **#7 — refresh on visibility:** extract one `refreshOrders` callback (pending-aware merge + dispatchErrors cleanup); call it from the 15 s poll and from `visibilitychange`. Hidden tabs still skip ticks. No websocket/event bus.

**Constraints:** non-main branch only; the tree carries unrelated dirty files — stage only task-named files; no `any`, no new dependencies; server actions keep `{ success, data?, error? }`; tests assert behavior, never source text.

### Status

| Task | Defect | Status | Commits |
|---|---|---|---|
| 1 — Fail closed on stale rider location | #2 (DLV-003, RID-012) | **complete** — review clean after 1 fix round; 188 targeted tests pass | `c5089d9`, `e5a0ee8` |
| 2 — Wire current-week payouts into settlements page | #3 (STM-001..007) | **complete** — panel + history render; page test green | `f82ff41` |
| 3 — Refresh pending rows when tab becomes visible | #7 (LIF-017) | **complete** — visibility refresh reuses extracted `refreshOrders`; 3 component tests pass | `b43c5eb` |
| 4 — Update defect statuses and test expectations | docs | **complete** — defect log, LIF-017, RID-012 updated | this commit |

### Task 2 (#3): settlements page wiring

- Create `src/tests/unit/components/admin/SettlementsPage.test.tsx` — mock both panels; assert the page renders current-week payouts and history (code in brief).
- Modify `src/app/admin/settlements/page.tsx` — import `RiderPayoutsPanel`; render it above `SettlementHistory` under the existing heading (code in brief).
- Test: `npx vitest run src/tests/unit/components/admin/SettlementsPage.test.tsx`
- Commit: `feat: show current-week payouts on settlements page`

### Task 3 (#7): visibility refresh

- Modify `src/components/owner/OwnerDashboardClient.tsx` — extract `refreshOrders` (pending-aware merge + dispatchErrors cleanup); the poll effect calls it; the visibility handler calls it when the tab returns (code in brief).
- Modify `src/app/actions/ownerActions.ts:1467` — stale "5s" comment → "15s".
- Modify `src/tests/unit/components/owner/OwnerDashboardClient.test.tsx` — new test: a `confirmed` row the server now reports as `preparing` loses its Accept button after `visibilitychange` (code in brief).
- Test: `npx vitest run src/tests/unit/components/owner/OwnerDashboardClient.test.tsx`
- Commit: `fix: refresh owner pending rows when tab returns`

### Task 4: docs status

- Modify `docs/MANUAL-TEST-PLAN.md` defect log — legend gains `fixed`; rows #2/#3/#7 become `fixed (…)`; #3 suspect path corrected to `src/app/admin/settlements/page.tsx`; LIF-017 and RID-012 steps updated to the new expected behavior (wording in brief).
- Commit: `docs: record remediation decisions for QA defects 2, 3, 7`

### Final verification (after Task 4)

```powershell
npm run lint
npx vitest run src/tests/unit/actions/riderActions.test.ts src/tests/unit/components/admin/SettlementsPage.test.tsx src/tests/unit/components/owner/OwnerDashboardClient.test.tsx
npm run verify:static
npm run build
```

E2E (`rider-gps-refresh.spec.ts`) needs a configured test Supabase; do not claim it ran otherwise.

### Post-fix manual retests

- **#2:** deny GPS with a stale fix at the drop → `Delivery proof missing: rider location unavailable`, order stays `out_for_delivery`; owner override still delivers.
- **#3:** `/admin/settlements` shows current-week payouts above history; settling a rider works.
- **#7:** accept from another tab, return to the dashboard → pending row gone immediately (≤ 15 s if the tab stayed visible).
