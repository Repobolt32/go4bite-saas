# Database

Supabase Postgres backing a clone-per-restaurant ordering app. The schema source of truth is `supabase/migrations/`. Every clone runs the same migrations; clone-specific values live in environment variables or [clone-config.sql](clone-config.sql), never in migrations.

## Data ownership

- `public` schema holds all application data. RLS is enabled broadly.
- Server Actions and API routes use the service-role client in [supabaseAdmin.ts](../src/lib/supabaseAdmin.ts), which bypasses RLS. Client-side `anon` reads are deliberately narrow.
- `restaurants` is the tenant anchor. Its local `id UUID` is used by foreign keys such as `orders.restaurant_id`; its separate `restaurant_id TEXT` is the tenant slug.
- Current deployments are single-restaurant, but tenant columns are retained so multi-tenant policies remain possible.

## Core tables by domain

### Catalog and menu

| Table | Purpose | Key relationships |
|---|---|---|
| `categories` | Menu sections | Referenced by `menu_items.category_id` |
| `menu_items` | Active menu catalog | `category_id -> categories.id` (set null on delete) |
| `items` | Legacy catalog | Referenced by `variations.item_id` |
| `variations` | Legacy item variants | `item_id -> items.id` |
| `addon_groups` | Add-on selection groups | `restaurant_id -> restaurants.id` |
| `addon_items` | Individual add-ons and prices | `addon_group_id -> addon_groups.id` |
| `attributes` | Menu tags/labels | Standalone lookup |
| `taxes` | Tax definitions | `restaurant_id -> restaurants.id` |
| `offers` | Active discounts / free delivery | Standalone; applied offers are snapshotted on orders |
| `dish_ratings` | Per-order dish ratings | `order_id -> orders.id` (cascade), `menu_item_id -> menu_items.id` (set null) |

### Orders and payments

| Table | Purpose | Key relationships |
|---|---|---|
| `orders` | Order header: customer, address, totals, status, payment state, assignment, timestamps | `restaurant_id -> restaurants.id`, `rider_id -> riders.id` (restrict), `batch_id -> batches.id` (restrict) |
| `order_items` | Ordered line items | `order_id -> orders.id` (cascade), `menu_item_id -> menu_items.id` (set null) |
| `customers` | Phone-keyed customer record | App-level association by phone; no FK from orders |
| `payments` | Older payment ledger | `order_id -> orders.id` (set null); current app code writes payment state on `orders`, not here |
| `order_pickup_codes` | Visual pickup code, minted on owner accept | One row per order; `order_id -> orders.id` (cascade), `restaurant_id -> restaurants.id` |
| `order_pickup_otps` | Rider pickup OTP + attempts/expiry | One row per order; `order_id -> orders.id` (cascade) |
| `order_returns` | Cancelled-after-pickup handback tracking | `order_id -> orders.id` (unique, cascade), `rider_id -> riders.id` (restrict); its `restaurant_id` is not FK-enforced |
| `order_return_otps` | Handback OTP + attempts/expiry | One row per order; `order_id -> orders.id` (cascade) |

`orders.items` is a JSONB snapshot; `order_items` is the relational line-item record. Treat both as order history, not live menu data.

### Settings and operations

| Table | Purpose | Key relationships |
|---|---|---|
| `app_settings` | Singleton-style config rows (`'global'`, `'1'`): delivery toggle/radius, fee slabs, rider payout, resto coordinates | No FK; per-clone values belong in `clone-config.sql` |
| `restaurant_settings` | Legacy single-row (`id = 1`) prep/auto-reject settings | No FK; `online_status` is retired in app code |
| `restaurant_profile` | Owner business/tax/billing display fields | 1:1 with `restaurants.id` (cascade) |
| `restaurant_payment_settings` | Owner-provided payment credentials and webhook secret | 1:1 with `restaurants.id` (cascade) |
| `owner_credentials` | Single row (`id = 'owner'`) password hash | No FK |
| `admin_session_state` | Single row (`id = 'global'`) admin token epoch | No FK |
| `cron_heartbeats` | Liveness of scheduled money crons | `name` primary key |
| `webhook_events` | Webhook dedupe ledger keyed by provider event id | `event_id` primary key |

### Riders and delivery

| Table | Purpose | Key relationships |
|---|---|---|
| `riders` | Rider identity, credentials, current location, token epoch | Referenced by assignments, locations, settlements, push, batches |
| `rider_locations` | Location breadcrumb history | `rider_id -> riders.id` (cascade) |
| `rider_settlements` | Weekly payout records, per tenant | `restaurant_id -> restaurants.id` (restrict); `rider_id -> riders.id` (restrict); unique per `(restaurant_id, rider_id, week_start)` |
| `rider_offer_rejections` | Offer cooldowns | Composite PK (`rider_id`, `order_id`), both FKs cascade |
| `push_subscriptions` | Native and web push tokens | `rider_id -> riders.id` (cascade) |
| `delivery_assignments` | Assignment log | Has `order_id` / `rider_id` columns, but no FK constraints are defined |
| `batches` | Multi-order rider trips | `rider_id -> riders.id` (restrict); `order_ids UUID[]` is an array, not an FK |

### Tenant

| Table | Purpose | Key relationships |
|---|---|---|
| `restaurants` | Local tenant/venue row; keyed by `restaurant_id` | Parent of tenant-scoped tables |
| `webhook_events` | Cross-tenant provider dedupe | No tenant key |

## Order and payment flow

1. A Server Action validates the cart and calls the `create_order_with_items` RPC. The RPC inserts `orders` + `order_items` atomically, stamps `restaurant_id` from the payload, enforces the idempotency key, and is executable only by `service_role`.
2. For online payment, a Razorpay order id is stored on `orders.razorpay_order_id`; checkout verification updates `orders.payment_status` / `razorpay_payment_id`.
3. Razorpay webhooks hit `/api/webhook/razorpay`, verify the signature, claim the event in `webhook_events`, then update `orders` payment/order state idempotently.
4. Status changes, rider assignment, pickup OTP/code closure, returns, and refunds run through Server Actions and service-role RPCs.

## Migrations

| Item | Detail |
|---|---|
| Baseline | [00000000000000_baseline.sql](../supabase/migrations/00000000000000_baseline.sql) creates extensions and the original 16 tables |
| Bootstrap | [20260401000000_bootstrap_base_tables.sql](../supabase/migrations/20260401000000_bootstrap_base_tables.sql) backfills tables/indexes needed for from-zero replay |
| Deltas | Remaining files under `supabase/migrations/` are dated, forward-only changes applied in filename order |
| Local reset | `supabase db reset` replays migrations and then the seed; enabled in [config.toml](../supabase/config.toml) |
| Remote push | `supabase db push` applies pending migrations |
| Seed | [seed.sql](../supabase/seed.sql) contains generic starter categories/items, no restaurant branding |

[apply_migrations.mjs](../scripts/apply_migrations.mjs) is a legacy ad-hoc runner with a hard-coded subset of migration files and an `app_settings` upsert. It is not the canonical replay path; prefer the Supabase CLI.

Rules:

- Never edit an applied migration; add a new dated file.
- Migrations must stay restaurant-neutral. Per-clone data (restaurant row, coordinates, radius, seed menu) belongs in [clone-config.sql](clone-config.sql), which is run manually and is not a migration.
- Avoid destructive changes (drop/rename/type narrowing) without explicit confirmation and a backfill plan.

## RLS and tenant keys

- Public catalog (`categories`, `menu_items`, `addon_groups`, `addon_items`, `items`, `variations`, `attributes`, `taxes`, `restaurants`, `app_settings`) allows `anon` SELECT. All writes require `service_role`.
- PII, financial, and operational tables (`orders`, `order_items`, `customers`, `payments`, `riders`, `rider_locations`, `delivery_assignments`, `batches`, OTP/return tables) are service-role only.
- Tables with RLS enabled and no policies deny all `anon`/`authenticated` access; `owner_credentials`, `restaurant_payment_settings`, `restaurant_profile`, `admin_session_state`, `cron_heartbeats`, and `push_subscriptions` follow this pattern. Some also revoke table grants explicitly.
- Narrow tracking views (`orders_tracking`, `orders_broadcast`, `riders_tracking`) still exist, but `anon` SELECT was revoked in [20260919000001_orders_tracking_security_invoker.sql](../supabase/migrations/20260919000001_orders_tracking_security_invoker.sql) and [20260919000004_revoke_anon_broad_grants.sql](../supabase/migrations/20260919000004_revoke_anon_broad_grants.sql). Current tracking reads go through Server Actions using the service-role client. Realtime WAL subscriptions do not fire on views.
- Tenant scope today is the `restaurants.id` UUID carried by `orders` (`20260930000000_orders_restaurant_id.sql`), plus `addon_groups`, `taxes`, `order_pickup_codes`, and `order_returns`. For future multi-tenancy, keep these keys and add policy predicates on the authenticated restaurant rather than dropping the columns.
- The tenant slug `restaurants.restaurant_id` is distinct from the UUID tenant key; do not join `orders.restaurant_id` to it.

RLS history and intent are documented in [20260906000001_enable_menu_rls.sql](../supabase/migrations/20260906000001_enable_menu_rls.sql), [20260906000002_tighten_rider_locations_rls.sql](../supabase/migrations/20260906000002_tighten_rider_locations_rls.sql), and the consolidated [20260909000000_consolidated_rls_lockdown.sql](../supabase/migrations/20260909000000_consolidated_rls_lockdown.sql).

## Canonical schema pointers

| Path | Role |
|---|---|
| [supabase/migrations/](../supabase/migrations/) | Canonical schema and RLS history |
| [supabase/schema.sql](../supabase/schema.sql) | Empty placeholder; do not treat as schema |
| [supabase/seed.sql](../supabase/seed.sql) | Local/reset starter menu data |
| [supabase/config.toml](../supabase/config.toml) | Local ports, migration and seed enablement |
| [docs/clone-config.sql](clone-config.sql) | Manual per-clone setup; not a migration |
| [src/types/database.types.ts](../src/types/database.types.ts) | Generated Supabase table/RPC types |
| [src/types/payment.ts](../src/types/payment.ts) | Order/payment status unions and Razorpay shapes |

Use [`src/types/database.types.ts`](../src/types/database.types.ts) for generated table and RPC types.

## Customer-unavailable journey (#214)

The single customer-unavailable authority is the evolved
`order_unreachable_reports` row (no parallel case table):

- `orders.customer_arrival_at/lat/lng` — DB-clock arrival proof (≤60 s old
  rider location, ≤200 m from delivery point), written by
  `record_customer_arrival(p_restaurant_id, p_order_id, p_rider_id)`.
- `order_unreachable_call_attempts` — per-order call-attempt ledger
  (`sequence`, `attempted_at`, rider, optional report link), written by
  `record_customer_call_attempt(...)`.
- `order_unreachable_reports.wait_started_at/wait_expires_at` — explicit
  7-minute DB-clock wait (CHECK expires = started + 7 minutes; previously the
  implicit 5-minute `cancel_due_at` protocol). `start_customer_unavailable_wait`
  requires arrival + ≥1 call attempt and returns the existing case on repeat.
- `declared_at`, `outcome` (`customer_unavailable` | `delivered` | `cancelled`),
  evidence/dispute columns and `return_id` prepare #216/#217 without changing
  the authority. A terminal order update (`delivered`/`cancelled`) auto-closes
  an open case (`owner_resolved` + `outcome`) with no money movement.
- `get_customer_unavailable_case(p_restaurant_id, p_order_id)` is the
  tenant-scoped read used by the rider dashboard and tracker.

All RPCs take `p_restaurant_id` first and assert the active rider membership;
`deliver_order` now also enforces DB-clock location proof (≤60 s, ≤200 m)
unless an audited owner override is supplied. The `unreachable-sla` cron
sweep no longer auto-cancels by elapsed time; it only closes stale reports
whose order is no longer out for delivery. Legacy `open_unreachable_report`
uses the same 7-minute wait. 5 → 7 minutes is also reflected in
`UNREACHABLE_WAIT_MINUTES` / `CUSTOMER_UNAVAILABLE_WAIT_MINUTES` and rider
copy.
