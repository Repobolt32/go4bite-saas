# SECURITY DEFINER audit (S4-09 / M7)

Live inventory of every `SECURITY DEFINER` function created by
`supabase/migrations/**`, with its tenant-scoping classification. Maintained by
the S4-09 ticket and enforced by
`src/tests/unit/migrations/secdefTenantAudit.test.ts`: the test fails when a
migration creates a `SECURITY DEFINER` function that has no row here.

Classification:

- **tenant-parameterized** — the current signature requires (or explicitly
  accepts) `p_restaurant_id`; cross-tenant ids are refused or read as
  not-found. Legacy tenant-less overloads are revoked and listed in the notes.
- **tenant-derived** — takes a parent-row id and resolves the tenant from that
  row, refusing a mismatch (for example a batch pair from two restaurants).
- **row-tenant** — a trigger function that operates on the triggering row and
  therefore inherits that row's tenant; it never scans another tenant.
- **global** — deliberately not tenant-scoped, with the reason recorded.
- **legacy-only** — retained for schema compatibility, no application caller,
  retired in the M10 cleanup.

| Function | Classification | Tenant source / notes |
|---|---|---|
| `allocate_order_invoice_number` | tenant-parameterized | `p_restaurant_id` and `p_order_id` both required; the order lookup is `restaurant_id = p_restaurant_id AND id = p_order_id`. Execute granted to `service_role` only (revoked from `PUBLIC`, `anon`, `authenticated`). |
| `auto_complete_stuck_orders` | tenant-parameterized | S4-09: `p_restaurant_id` required; the zero-arity overload is dropped. |
| `auto_reject_expired_orders` | global | Deployment-wide auto-cancel sweep bound to one pg_cron job; every UPDATE is per-order and already tenant-stamped. S4-09 did not rename it (the S4 spec §11 names only auto-complete and force-close). |
| `block_deliver_cancelled` | row-tenant | BEFORE trigger on `orders`; reads `OLD`/`NEW` only. |
| `bump_admin_session_version` | legacy-only | Pre-M6 global admin epoch. Loses all application callers in the S4-02 auth cutover; retired in M10. |
| `claim_webhook_event` | tenant-parameterized | S4-08: `p_restaurant_id` required; the ledger primary key is `(restaurant_id, event_id)` and the tenant-less overloads are dropped. |
| `claim_whatsapp_outbox` | tenant-parameterized | `p_restaurant_id` optional for the legacy global worker; when supplied the claim is tenant-scoped. |
| `clear_auth_attempts` | global | Rate-limit bookkeeping keyed by the caller-supplied throttle key. |
| `consume_auth_attempt` | global | Rate-limit bookkeeping keyed by the caller-supplied throttle key. |
| `consume_owner_recovery_code` | tenant-parameterized | `p_restaurant_id` required. |
| `consume_recovery_otp` | tenant-parameterized | `p_restaurant_id` required. |
| `consume_totp_step` | tenant-parameterized | `p_restaurant_id` required. |
| `create_order_with_items` | tenant-parameterized | Current overload requires `p_restaurant_id` and persists `rider_earning`, `rider_base_pay`, `rider_return_pay`, `rider_peak_pay`; the 2-argument overload is revoked and refuses the call. |
| `assign_order_friendly_id` | row-tenant | Trigger on `orders`; reads `NEW` and looks up the tenant's `restaurant_profile.order_prefix` and per-tenant/day `order_daily_counters` row. |
| `create_rider_join_code` | tenant-parameterized | `p_restaurant_id` required. |
| `db_now` | global | Clock utility with no table access. |
| `deliver_order` | tenant-parameterized | Current overload requires `p_restaurant_id`; the older UUID/NUMERIC overloads are revoked. |
| `deliver_order_leave_at_door` | tenant-parameterized | `p_restaurant_id` required. |
| `disconnect_rider_membership` | tenant-parameterized | `p_restaurant_id` required. |
| `dispatch_pickup_order` | tenant-parameterized | Current overload requires `p_restaurant_id`; the legacy overload is revoked. |
| `enqueue_whatsapp_confirmation` | tenant-derived | Looks the order up by id and stamps its `restaurant_id` on the outbox row. |
| `finalize_webhook_event` | tenant-parameterized | S4-08: `p_restaurant_id` required; finalizes only `(restaurant_id, event_id)`. |
| `finish_whatsapp_outbox` | global | Worker settles one outbox message by id; the tenant was stamped at enqueue. |
| `force_close_stale_returns` | tenant-parameterized | S4-09: `p_restaurant_id` required; the tenant-less `(INTEGER)` overload is dropped. |
| `get_pending_recovery_otp` | tenant-parameterized | `p_restaurant_id` required. |
| `guard_order_items_immutable` | row-tenant | Trigger on `order_items`; reads `OLD`/`NEW` only. |
| `increment_rider_settlement` | legacy-only | S4-09 `COMMENT` classification. No application callers; `settle_rider_week` maintains `riders.total_settled`. Retired in M10. |
| `issue_recovery_otp` | tenant-parameterized | `p_restaurant_id` required. |
| `join_batch` | tenant-derived | Resolves the restaurant from both orders, refuses a cross-tenant pair, and updates stop `rider_earning`, `rider_base_pay`, `rider_return_pay` while preserving frozen `rider_peak_pay`; replaced 14-arg overload is revoked and dropped, 18-arg granted to `service_role` only. |
| `join_batch_held_pair` | tenant-derived | Same batch-pair tenant assertion and stop `rider_earning` / `rider_base_pay` / `rider_return_pay` update preserving frozen `rider_peak_pay`; replaced 14-arg overload is revoked and dropped, 18-arg granted to `service_role` only. |
| `mark_customer_reached` | tenant-parameterized | `p_restaurant_id` required. |
| `open_unreachable_report` | tenant-parameterized | `p_restaurant_id` required. |
| `provision_tenant` | global | Platform provisioning creates restaurants and accounts; it is the only allowed restaurant-creation path. |
| `purge_old_rider_locations` | global | Retention sweep by timestamp; deletes location rows across whatever tenants own them. |
| `purge_rider_offer_rejections` | global | Retention sweep by `p_cutoff`. |
| `record_customer_call` | tenant-parameterized | `p_restaurant_id` required. |
| `record_pickup_code_failure` | tenant-parameterized | Current overload requires `p_restaurant_id`; the legacy overload is revoked. |
| `record_recovery_otp_failure` | tenant-parameterized | `p_restaurant_id` required. |
| `record_rider_location` | tenant-parameterized | Current overload requires `p_restaurant_id`; the legacy overload is revoked. |
| `record_unreachable_retry` | tenant-parameterized | `p_restaurant_id` required. |
| `redeem_rider_join_code` | tenant-parameterized | `p_restaurant_id` required. |
| `reject_offline_batch_assign` | row-tenant | Trigger on `orders`; reads `NEW` and its batch only. |
| `reject_rapido_rider_assign` | row-tenant | Trigger on `orders`; reads `NEW` only. |
| `resolve_customer_unreachable` | tenant-parameterized | `p_restaurant_id` required; strips `rider_return_pay` and `rider_peak_pay` to 0 on stage-3 unreachable cancel while keeping `rider_base_pay` (or legacy `rider_earning`). |
| `set_rider_location_updated_at` | row-tenant | Trigger on `riders`; reads `OLD`/`NEW` only. |
| `settle_rider_week` | tenant-parameterized | Current 12-argument overload requires `p_restaurant_id`; persists `delivered_base_pay`, `delivered_return_pay`, `delivered_peak_pay`; applies unapplied tenant penalties once across all weeks, marks `order_returns.penalty_applied_*`, floors cash paid at `max(0, net)`, and carries unabsorbed penalty in tenant-keyed `rider_debt_balances` (per `(restaurant_id, rider_id)`). The 9-argument overload is revoked/dropped and the 8-argument overload is revoked. |
| `trigger_enqueue_whatsapp_confirmation` | row-tenant | Trigger on `orders`; enqueues for `NEW` only. |
| `upsert_customer_from_order` | row-tenant | Trigger on `orders`; upserts the `(restaurant_id, phone)` customer of `NEW`. |
| `verify_delivery_code` | tenant-parameterized | Current overload requires `p_restaurant_id`; the legacy overload is revoked. |
| `verify_pickup_code` | tenant-parameterized | Current overload requires `p_restaurant_id`; the legacy overload is revoked. |
| `accept_second_order_batch_v2` | tenant-parameterized | Ticket #202: `p_restaurant_id` required first arg; every order, batch, rejection and payout-settings lookup carries `restaurant_id = p_restaurant_id`, rider must be an active member at the tenant, and capacity counts only `(restaurant_id, rider_id)`. Ticket #205: reads per-tenant `restaurant_settings_v2.batching_enabled` under the existing `FOR SHARE` tenant settings-row lock (missing row = enabled) and refuses `batching_disabled` before any writes. Execute granted to `service_role` only. |
| `close_customer_unavailable_case_on_terminal` | row-tenant | #214 AFTER trigger on `orders`; closes open cases for `NEW.id`/`NEW.restaurant_id` only. |
| `get_customer_unavailable_case` | tenant-parameterized | #214 `p_restaurant_id` required; reads the order's report, call attempts, and alert row scoped to that tenant. |
| `record_customer_arrival` | tenant-parameterized | #214 `p_restaurant_id` required; locks the tenant order, asserts assigned rider + active membership, pickup proof, DB-clock 60s/0.2km arrival. |
| `record_customer_call_attempt` | tenant-parameterized | #214 `p_restaurant_id` required; appends the per-order call-attempt ledger row and mirrors legacy report timestamps. |
| `start_customer_unavailable_wait` | tenant-parameterized | #214 `p_restaurant_id` required; one idempotent 7-minute DB-clocked wait on `order_unreachable_reports` and exception-safe urgent alert enqueue. |
| `attach_customer_unavailable_evidence` | tenant-parameterized | #216 `p_restaurant_id` required; locks the tenant order + latest wait case, asserts assigned rider/membership, DB-clock wait elapsed, content type/size and tenant/order/case-prefixed path before storing evidence metadata. |
| `list_expired_customer_unavailable_evidence` | tenant-parameterized | #216 `p_restaurant_id` required; lists closed, resolved, undisputed evidence cases whose 7-day post-resolution (or post-dispute-close) DB clock has elapsed. |
| `mark_customer_unavailable_evidence_purged` | tenant-parameterized | #216 `p_restaurant_id` required; clears the evidence path only when the case is still eligible (no open dispute, clock elapsed) and the path still matches. |
| `set_customer_unavailable_dispute` | tenant-parameterized | #216 `p_restaurant_id` required; locks the latest wait case on the tenant order and opens/closes the owner dispute, resetting the retention clock on close. |
| `cancel_order_batch_cleanup` | tenant-parameterized | Ticket #203: `p_restaurant_id` required first arg; target order, all same-batch member lookups/locks/updates, batch lock/delete, and survivor lookup carry `restaurant_id = p_restaurant_id`. Execute granted to `service_role` only. |
| `cancel_order_batch_cleanup_v2` | tenant-parameterized | Ticket #203: `p_restaurant_id` required first arg; expected-survivor snapshot and tenant `restaurant_settings_v2` payout snapshot are compared under lock; every order/batch read, lock, update, and delete is tenant-filtered. Execute granted to `service_role` only. |
| `dispatch_order_pickup` | tenant-parameterized | Ticket #203 per-parcel wrapper: delegates to `dispatch_order_pickup_v2` with `p_restaurant_id`; legacy batch-wide `dispatch_pickup_order` stays until retirement. Execute granted to `service_role` only. |
| `dispatch_order_pickup_v2` | tenant-parameterized | Ticket #203: `p_restaurant_id` required first arg; locks only tenant-owned seed order + batch members, normalizes invalid pre-pickup batches through tenant-scoped normalize, sets `manual_dispatch_by`, and updates/closes only the requested parcel. Execute granted to `service_role` only. |
| `normalize_invalid_prepickup_batch` | tenant-parameterized | Ticket #203: `p_restaurant_id` required first arg; boolean wrapper over `normalize_invalid_prepickup_batch_v2`. Execute granted to `service_role` only. |
| `normalize_invalid_prepickup_batch_v2` | tenant-parameterized | Ticket #203: `p_restaurant_id` required first arg; locks tenant batch members/batch row, verifies expected survivor + tenant payout snapshots under lock, and only updates/deletes tenant-filtered rows. Execute granted to `service_role` only. |
| `report_pickup_issue` | tenant-parameterized | Ticket #203: `p_restaurant_id` required first arg; target order, batch members, pickup codes, batch lock/delete, and survivor updates are tenant-filtered; locks selected rider row + per-rider advisory lock. Execute granted to `service_role` only. |
| `report_pickup_issue_v2` | tenant-parameterized | Ticket #203: `p_restaurant_id` required first arg; hardening body with expected-survivor and tenant payout snapshots under lock; all order/batch/pickup-code queries and updates are tenant-filtered. Execute granted to `service_role` only. |
| `verify_order_pickup_code` | tenant-parameterized | Ticket #203 per-parcel wrapper: delegates to `verify_order_pickup_code_v2` with `p_restaurant_id`; legacy batch-wide `verify_pickup_code` stays until retirement. Execute granted to `service_role` only. |
| `verify_order_pickup_code_v2` | tenant-parameterized | Ticket #203: `p_restaurant_id` required first arg; requires active rider membership at the tenant, locks only tenant-owned seed order + batch members, normalizes invalid pre-pickup batches through tenant-scoped normalize, and updates/closes only the requested parcel. Execute granted to `service_role` only. |
Related non-`SECURITY DEFINER` guard: `enforce_rider_active_cap()` is a plain
BEFORE trigger on `orders`. S4-09 scopes its count to
`restaurant_id = NEW.restaurant_id`, so the active-order cap is per restaurant.
Ticket #205 makes it switch-aware: it takes the per-rider advisory lock, reads
`restaurant_settings_v2.batching_enabled` for `NEW.restaurant_id` under `FOR
SHARE` (missing row = enabled), applies cap 1 when off / 2 when on, and runs
only on assignment transitions (non-null rider on INSERT or rider_id changing
to non-null on UPDATE), so status-only updates and grandfathered pairs are not
refused. Function stays `SECURITY INVOKER` with `search_path = public`.
