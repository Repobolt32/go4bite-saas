# Petpooja POS Integration — Specification

Date: 2026-11-11
Status: Draft for owner review
Builds on: `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md` §0.2 (locked decisions) and §G (POS design)
Related: `docs/plans/2026-10-17-petpooja-billing-PLAN.md` — printed-bill layout only; it is **not** this integration.

## 1. Goal

A restaurant running Petpooja can connect its custom go4bite website with four Petpooja-issued credentials and run real orders end-to-end:

- the website mirrors the Petpooja menu and stock;
- website orders land in Petpooja POS;
- order status, stock, and store-open state stay consistent;
- no double entry, no vendor fields in core tables, no cross-tenant leakage.

**Success is a pilot outlet completing this in staging/production — not "tests pass."**

## 2. Binding decisions

1. **API:** Petpooja Online Ordering API V2.1.0; every call is `POST`; menu/status calls authenticate with headers, `save_order` authenticates in the body (confirm on staging).
2. **Credentials:** one set per outlet — App Key, App Secret, Access Token, `restID`. Stored encrypted per tenant in `pos_integrations`; no global env fallback; never logged or sent to the browser.
3. **Menu master:** Petpooja owns menu and stock for POS-backed tenants. The website mirrors it. The public API documents POS→integrator menu push/fetch, **not** website→POS menu upload; admin menu editing is disabled for these tenants.
4. **Adapter boundary:** all Petpooja field names, payloads, and endpoints live under `src/lib/pos/**`; core tables/actions use neutral names. Core tables do not gain vendor columns.
5. **Tenant isolation:** tenant comes from the path/session; every callback asserts `restID` and order mapping against that tenant; a cross-tenant write is a release blocker.
6. **Status baseline:** reconciliation + manual status is mandatory; callbacks are optional until confirmed on staging. Tracking must never depend on a callback alone.
7. **Payments (open, Q7):** one owner per tenant. Default for the first pilot: website collects via Razorpay, then the POS order is marked paid. Do not implement both.
8. **Delivery (open, Q8):** default for the first pilot: website riders; send `rider_data` in `save_order`. Disable local assignment when the POS/delivery partner owns delivery.
9. **DB:** the live test DB is reset and rebuilt from migrations (SaaS report §0.2); M12 is additive.
10. **Dual-mode (open, Q6):** recommended yes — native-menu tenants remain; POS-backed tenants are additive. VCs include a native tenant to prove no regression.

## 3. Scope

| In scope | Out of scope |
|---|---|
| Connect/test per-tenant Petpooja credentials | Petpooja-hosted website or its ordering widget |
| Menu mirror, external-ID mapping, Push Menu | Uploading a website menu into Petpooja |
| Checkout mapping guard + `save_order` push | Petpooja billing/printing (separate plan) |
| Status callback (if enabled) + polling + manual status | Full delivery-partner integration beyond `rider_data` |
| Stock and store open/close sync | Other POS vendors (schema stays provider-neutral) |
| Admin connection/mapping/health UI | Changing core tables to Petpooja's shape |
| Reconciliation, retries, replay ledger | Replacing Petpooja or building a POS |

## 3.1 Prerequisites

- **Tenant core first:** P1 exists (`src/lib/tenant.ts` + `src/lib/tenantDb.ts` + slug routing + a menu vertical slice). POS also needs P2 (tenant-scoped orders), P3 (rider memberships), and P4 (accounts/auth); it cannot be bolted onto P1 alone.
- **Merchant-side access:** the restaurant's Petpooja account has API access enabled and Petpooja has issued the four credentials for that outlet.
- **Public HTTPS:** a deployed domain with per-tenant callback URLs; `localhost` cannot receive Petpooja callbacks.
- **Feature confirmation:** verify on Petpooja staging whether the merchant's plan exposes add-ons/taxes/combos, order-status callbacks (and enum), cancel, stock, and store status. Gate the UI on what is actually available.
- **DB:** reset/rebuild complete (SaaS report §0.2; not yet evidenced) and M12 applied.

> **Reality check:** Petpooja's hosted website/widget is a separate Petpooja product. For a custom website there is no plug-and-play "add URL" field: compatibility means implementing the API contract below and giving Petpooja the issued credentials + callback endpoints.

## 4. Current state (reconciled 2026-11-20)

- **Code:** P1 tenant foundation is implemented: `src/lib/tenant.ts`, `tenantSlug.ts`, `tenantDb.ts`, `src/proxy.ts` slug rewrite, tenant-scoped menu read, and the tenant-scoping gate all exist (commits `5b58072..7f509df`). `src/lib/pos/**` does not exist yet. P2 (order graph), P3 (rider memberships), and P4 (accounts/auth) are not started, so this spec is not executable yet.
- **DB:** M1-M3 now exist in the repo (`20261111000000`-`20261111000002`). The live project still needs the reset/rebuild described in SaaS report §0.1/§0.2; that Task 0 work is not evidenced (the schema dump is 0 bytes). Apply M12 only after P1-P4 and the DB reconciliation.
- **Petpooja contract:** credentials are issued by Petpooja; menu/stock/store are POS-owned; `save_order` accepts `restID` + `callback_url`; cancel status `-1` is documented; callback availability/status enum is not consistent across public integration guides.
- **Separate work:** `2026-10-17-petpooja-billing-PLAN.md` is a display-only bill-layout plan with VC-1..VC-11; it does not implement POS connectivity.

## 5. Data model (M12)

| Table | Required shape |
|---|---|
| `pos_integrations` | `restaurant_id` FK, `provider` (`petpooja`), `external_restaurant_id`, encrypted `app_key`/`app_secret`/`access_token`, `status` (`connected/error/disabled`), `last_menu_sync_at`, `last_error`, timestamps. PK `(restaurant_id, provider)`; unique `(provider, external_restaurant_id)`. |
| `pos_menu_map` | `restaurant_id`, `provider`, `entity_type` (`category/item/variation/addon_group/addon_item`), `local_id` (nullable), `external_id`, `raw JSONB`, `synced_at`. Unique `(restaurant_id, provider, entity_type, external_id)` + partial unique on non-null `local_id`. |
| `pos_order_map` | `restaurant_id`, `order_id`, `provider`, `external_order_id`, `client_order_id`, `push_status` (`pending/pushed/failed/cancelled`), `attempts`, `last_error`, timestamps. Unique `(restaurant_id, order_id)`. |
| `pos_events` | `restaurant_id`, `provider`, `event_type` (`push_menu/order_status/stock/store_status`), `external_event_id`, `payload JSONB`, `status`, `received_at`, `processed_at`. Unique `(restaurant_id, provider, event_type, external_event_id)` where the id is present; otherwise dedupe by payload hash. |

All four: `restaurant_id NOT NULL`, RLS deny-all, service_role only, tenant-gatekeeper access. No existing tenant table gains a Petpooja column.

## 6. Flows and ideal behavior

### 6.1 Connect

1. Admin opens Settings → POS and enters App Key, App Secret, Access Token, `restID`.
2. Server validates non-empty values, rejects a `restID` already bound to another tenant, encrypts secrets, and calls a read-only Petpooja menu fetch as a connection test.
3. On success: store `status='connected'`, trigger a menu sync, show sync/mapping health.
4. On failure: save nothing usable, show Petpooja's error class (bad creds, network, wrong outlet), never echo secrets.

### 6.2 Menu sync

1. Petpooja Push Menu calls `/<slug>/api/pos/petpooja/menu`, or the website pulls the mapped menu.
2. Upsert categories/items/variations/add-on groups/add-ons into mirror rows and `pos_menu_map`; preserve external IDs.
3. Storefront shows only mapped + available rows for POS tenants; prices come from the latest sync.
4. A removed/unavailable POS item disappears from the site; an unmapped local item is never orderable.
5. Admin sees last sync time, counts, and mapping errors; menu editing is read-only.

### 6.3 Checkout and order push

1. Cart lines resolve to Petpooja item/variation/add-on IDs.
2. Any unresolved line blocks checkout **before** an order row is created.
3. Price/availability are revalidated at submission; a stale cart fails with a clear message.
4. Create the local order, then push `save_order` with `restID`, `callback_url`, customer/order/items, taxes/charges, payment mode, prep time, OTP, and rider data (when the website owns delivery).
5. Persist `pos_order_map` with the local order ID as the idempotency key; a retry cannot create a second POS order.
6. Show "sent to restaurant"; never show "accepted" until the POS or restaurant says so.

### 6.4 Status

1. If callbacks are enabled: `/<slug>/api/pos/petpooja/order-status` validates tenant + `restID` + order mapping, ledgers the event, then translates the POS state.
2. If callbacks are unavailable: a cron polls recent pushed orders; the restaurant can set accepted/ready/delivered in the website admin.
3. Status transitions are monotonic; a terminal state never regresses. Unknown states are logged, not guessed.
4. Customer tracking reflects the translated state and never depends on a single callback.

### 6.5 Stock and store

- Item/add-on in/out toggles hide/show the item on the storefront for that tenant only.
- Store offline blocks new checkout for that tenant only; other tenants are unaffected.
- Website-side changes never overwrite Petpooja state.

### 6.6 Cancel and refund

- Website cancellation calls the documented Petpooja cancel status (`-1`).
- Refunds stay in the website's payment flow; if the POS rejects after payment, refund + notify.
- A POS cancellation updates the local order only when it maps to the same tenant/order.

### 6.7 Reconciliation

A cron loops POS-backed tenants and:

- re-pulls stale menus and stock;
- retries failed/pending pushes with backoff;
- polls orders with no terminal status;
- alerts on repeated failures and never silently drops an order.

### 6.8 Failure behavior

| Failure | Required behavior |
|---|---|
| Petpooja timeout / 5xx | Retry with backoff; local order remains; no duplicate POS order; alert after threshold |
| 429 / rate limit | Back off, queue, retry; no data loss |
| Bad credentials | Mark integration `error`; block new pushes; admin sees actionable error |
| `restID` mismatch | Reject callback/push; no state change; security log |
| Stale menu/price | Block checkout or refresh; never charge a divergent total silently |
| Duplicate event | Ledger dedupe; no double status/stock change |
| Missed callback | Poll/manual path catches up |
| POS down | Orders queue as pending; customer sees "sent, awaiting confirmation" not "accepted" |

## 7. Security and tenant isolation

- Secrets encrypted with `APP_ENCRYPTION_KEY`; decrypted only inside the adapter.
- No credentials in client bundles, logs, error messages, or audit payloads.
- Callbacks: tenant from path, `pos_integrations` lookup, `restID` assert, order-mapping assert, replay ledger, rate limit. If Petpooja provides a shared token/header, verify it per tenant.
- Service-role access only through the tenant gatekeeper; `pos_*` tables are never anon-readable.
- No user-supplied base URL; the Petpooja host is fixed. No SSRF surface.
- Cross-tenant menu/order/status access is a release blocker, not a bug.

## 8. Verification strategy

**Real vs mock boundary**

- Real: adapter normalization, mapping logic, payload builders, status translation, tenant gatekeeper, server actions, DB writes, admin form behavior, checkout guard.
- Mock only external I/O: Petpooja HTTP (local fake server or `fetch` stub), payment gateway, clock.
- Never mock the module under test; never assert only `toHaveBeenCalled()` for money/order/tenant behavior.

**Levels**

1. Unit: pure mapping/payload/status logic.
2. Integration: real test Postgres + real adapter + fake Petpooja HTTP server; assert rows and payloads.
3. E2E smoke: real app, fake Petpooja server, one POS tenant + one native tenant.
4. Pilot: one real outlet with Petpooja staging/production credentials; manual evidence.

**Not sufficient:** lint/build passing; a test file existing; a snapshot; a mock returning what the test fed it; "the function was called."

## 9. Verification criteria (goal session)

Each VC must drive the real module named and assert on the output/DB/payload. "Evidence" means the command + observed result, not a claim.

### VC-1 — Connect stores encrypted credentials and proves them

- **Setup:** tenant A admin, fake Petpooja accepts the 4 values.
- **Action:** submit the connection form.
- **Assert:** a `pos_integrations` row exists with `status='connected'`, `external_restaurant_id` correct; secrets are not plaintext at rest and never appear in the server response; a menu fetch was attempted.
- **Fail if:** secrets are plaintext, logged, or the row is created without a successful test.

### VC-2 — Wrong credentials and cross-tenant `restID` are rejected

- **Setup:** fake Petpooja rejects bad keys; tenant B already owns a `restID`.
- **Action:** connect tenant A with bad keys; then with B's `restID`.
- **Assert:** both fail with distinct errors; no usable integration row; no secret echo.
- **Fail if:** either is stored as connected or the error reveals a secret.

### VC-3 — Menu mirror and external IDs

- **Setup:** fake Petpooja menu with categories, items, one variation, one add-on group.
- **Action:** run menu sync for tenant A.
- **Assert:** mirror rows and `pos_menu_map` contain every entity with the correct external IDs; the storefront returns only mapped/available items with POS prices.
- **Fail if:** an item is orderable without a mapping, or another tenant sees A's rows.

### VC-4 — Push Menu updates and removals

- **Setup:** tenant A synced; fake Petpooja pushes a price change and removes an item.
- **Action:** POST the Push Menu callback to A's path.
- **Assert:** price updates; removed item is no longer orderable; `pos_events` has one ledger row.
- **Fail if:** removed item stays orderable, or a duplicate push double-applies.

### VC-5 — Checkout blocks unmapped lines

- **Setup:** tenant A cart with one mapped item and one unmapped item.
- **Action:** submit checkout.
- **Assert:** `{success:false}` with a mapping error; no `orders` row is created; no `save_order` call.
- **Fail if:** an order row or POS push happens.

### VC-6 — `save_order` payload is complete and tenant-correct

- **Setup:** tenant A and B both POS-backed; valid cart for A.
- **Action:** place the order.
- **Assert:** the captured payload uses A's `restID`/credentials only; includes order type, customer, items with POS IDs, taxes/charges, payment mode, prep time, OTP when applicable, rider data when the website owns delivery, and A's `callback_url`; totals reconcile with the local order.
- **Fail if:** any B credential/ID leaks, a required field is missing, or totals diverge.

### VC-7 — Order push is idempotent

- **Setup:** fake Petpooja returns a transient timeout on the first push, then succeeds.
- **Action:** create the order; let the retry run.
- **Assert:** exactly one POS order and one `pos_order_map`; a second retry does not create another.
- **Fail if:** duplicate POS orders or duplicate local orders result.

### VC-8 — Status callback is tenant-safe and replay-safe

- **Setup:** order mapped for A; callbacks enabled in the fake.
- **Action:** send a valid status event; send the same event again; send it to B's path.
- **Assert:** A's order advances once; replay is a no-op; B is rejected with no state change.
- **Fail if:** cross-tenant update or double transition.

### VC-9 — No-callback mode still works

- **Setup:** fake Petpooja provides no status callbacks; order is pushed.
- **Action:** run the poller; restaurant sets accepted/ready/delivered in the admin.
- **Assert:** local status and customer tracking update; no fabricated "accepted" without evidence.
- **Fail if:** tracking stalls forever or accepts a status the POS never confirmed without manual action.

### VC-10 — Stock and store toggles are tenant-scoped

- **Setup:** tenants A and B, both POS-backed.
- **Action:** mark an A item out of stock; mark A store offline.
- **Assert:** A's item/storefront reflects it; B is unchanged; checkout for A is blocked while offline.
- **Fail if:** B is affected or the website writes state back to Petpooja.

### VC-11 — Cancel and refund path

- **Setup:** paid A order pushed to the POS; cancellation allowed.
- **Action:** cancel; fake Petpooja records the cancel `-1`.
- **Assert:** cancel payload is sent once; local status is cancelled; refund path is triggered per the payment owner; B unaffected.
- **Fail if:** cancel is sent twice, or a refund/cancel crosses tenants.

### VC-12 — Totals reconcile

- **Setup:** cart with taxes, delivery fee, discount.
- **Action:** create the order and capture the local totals + `save_order` payload.
- **Assert:** item subtotal, tax, delivery, discount, and grand total reconcile exactly (to the paisa) between local order, payload, and confirmation UI.
- **Fail if:** any displayed/charged total differs.

### VC-13 — Admin UI is honest and read-only

- **Setup:** connected POS tenant with a mapping error.
- **Action:** open Settings → POS and the menu admin.
- **Assert:** last sync, status, and mapping error are visible; menu editing is disabled with a "managed in Petpooja" notice; disconnect requires confirmation.
- **Fail if:** the UI implies menu edits sync to Petpooja, or hides a failed sync.

### VC-14 — Secrets never escape

- **Setup:** connected tenant; inspect API responses, HTML, logs, error messages, and audit rows.
- **Action:** trigger a failed sync and a failed connection.
- **Assert:** no App Secret/Access Token appears anywhere; only masked identifiers.
- **Fail if:** any secret is readable by a browser or log.

### VC-15 — Tenant A/B isolation across all surfaces

- **Setup:** A and B with distinct `restID`s, menus, orders, and credentials.
- **Action:** exercise menu, checkout, callbacks, stock, store, and admin reads as each tenant.
- **Assert:** no A row is readable/writable from B; mismatched `restID` is rejected; caches/storage keys are tenant-scoped.
- **Fail if:** any cross-tenant read/write, including cache hits.

### VC-16 — Failure handling

- **Setup:** fake Petpooja returns timeout, 5xx, 429, and malformed JSON in sequence.
- **Action:** create and retry an order; run reconciliation.
- **Assert:** the local order survives; retries back off; no duplicate; alert/error is recorded; customer sees an honest pending state.
- **Fail if:** data loss, duplicate push, or a false "accepted."

### VC-17 — Native tenant regression

- **Setup:** one native-menu tenant C and one POS tenant A.
- **Action:** browse C, place a native order, edit C's menu; then run A's POS flow.
- **Assert:** C's menu/order/admin behavior is unchanged; A's POS state does not leak into C; the A/B isolation suite stays green.
- **Fail if:** native tenants are forced into POS mode or their checkout breaks.

### VC-18 — Real pilot evidence

- **Setup:** one real restaurant with Petpooja staging/production credentials and a public HTTPS deployment.
- **Action:** connect, sync the real menu, place one real order, confirm it in Petpooja, change an item's stock, and (if enabled) receive a status callback.
- **Assert:** all of the above work with real Petpooja; no manual DB edits; evidence includes timestamps, order IDs, and screenshots/log excerpts.
- **Fail if:** the pilot requires code changes not covered by the spec or manual data fixes.

## 10. Goal-session acceptance

**Preconditions**

- DB reset and rebuilt; M12 applied.
- Fake Petpooja server + fixtures for tenants A (POS), B (POS, isolation), C (native).
- Petpooja staging credentials for the pilot outlet (4 values).
- Public HTTPS callback URL for the pilot tenant.

**Run**

1. `npm run lint`
2. Targeted unit/integration tests for the POS modules.
3. `npm run build`
4. `npm run test:e2e:smoke` (or the POS smoke spec) with the fake server.
5. Manual pilot (VC-18).

**Pass**

- All VCs pass with recorded evidence.
- No cross-tenant leak, no secret exposure, no duplicate charge/order, no lost order.
- Native tenant regression green.
- Pilot completes without manual DB edits.

**Stop conditions (release blockers)**

- Any cross-tenant read/write.
- Secret exposure.
- Double charge or duplicate POS order.
- Silent order loss.
- Pilot requires manual DB repair.

Evidence artifact: `docs/plans/2026-11-11-petpooja-pos-EVIDENCE.md` (created during the goal session, not by this spec).

## 11. Open decisions

| ID | Question | Default if unanswered |
|---|---|---|
| Q6 | Dual-mode or Petpooja-only? | Dual-mode; native tenants remain. |
| Q7 | Who collects payment? | Website (Razorpay), then mark POS paid. |
| Q8 | Who owns delivery? | Website riders; send `rider_data`. |
| Q9 | Website→POS menu write-back? | No; Petpooja is menu master. |
| Q10 | Are status callbacks available? | Treat as optional; poll + manual status. |

These defaults keep the VCs executable; confirm Q7/Q8 before VC-6/VC-11/VC-18 are marked passed.

## 12. Sources

- Petpooja Online Ordering API V2.1.0 — https://onlineorderingapisv210.docs.apiary.io/
- Petpooja restaurant website product — https://www.petpooja.com/poss/restaurant-website
- Deonde Petpooja connection guide — https://help.deonde.co/articles/how-to-connect-petpooja-pos-in-deonde
- Yelo Petpooja guide — https://help.jungleworks.com/yelo/faqs-yelo/petpooja-integration-2/
- Zopping Petpooja connector — https://zopping.com/developers/guides/integration-petpooja
- Menuthere Petpooja online ordering — https://menuthere.com/en/solutions/petpooja
- API review (auth placement, callbacks, no WebSocket) — https://github.com/api-evangelist/petpooja/blob/main/review.yml
- SaaS plan (tenant core, M12, §G) — `docs/plans/2026-10-30-multi-tenant-saas-REPORT.md`
