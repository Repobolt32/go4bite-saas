# Multi-Tenant Conversion — Detailed Analysis

**Date:** 2026-10-23
**Scope:** white-label SaaS conversion of the single-restaurant delivery template
**Status:** Analysis only. No code or schema changes are included in this document.

## 1. Verdict

The direction is correct, with one correction: what was described is **white-label SaaS**, not a marketplace.

- Restaurant signs up → gets admin/POS, storefront, riders → that is SaaS.
- "One universal app listing all restaurants" → that is a marketplace (DoorDash model), a different business with commissions and discovery. The decision is to stay with SaaS.
- Plan-gated branding ($40 plan = restaurant brand, otherwise platform brand) is viable, but it adds a subscription/plan layer that does not exist yet.
- This is **not a fork-and-tweak**. It is a re-architecture of tenancy, auth, routing, payments, and rider assignment. The order/batch/settlement/tracking logic is the reusable asset.

## 2. What the codebase does today

### Tenancy

- One deployment = one restaurant. `NEXT_PUBLIC_RESTO_ID` resolves the tenant row through `getDeploymentTenantId()` (`src/lib/razorpayCredentials.ts:27`).
- `restaurants.id` (UUID) is the real tenant key; `restaurants.restaurant_id` (text) is the license/clone slug.
- Only these tables have `restaurant_id` today: `addon_groups`, `taxes`, `orders`, `restaurant_profile`, `restaurant_payment_settings`, `order_returns`.
- Missing on `categories`, `menu_items`, `items`, `offers`, `batches`, `dish_ratings`, `rider_settlements`, `restaurant_settings`.

### Auth

- One owner password per deployment (`ADMIN_PASSWORD` or `owner_credentials` row `id='owner'`).
- Custom JWTs for admin, rider, customer (`src/lib/auth.ts`).
- No accounts, no signup, no memberships, no roles.
- Admin session revocation is a single global epoch (`admin_session_state.id='global'`).
- `src/proxy.ts` only guards `/admin/:path*` and verifies the JWT with raw `JWT_SECRET`, which diverges from `verifyAdminSession()`.

### Settings

- Two global singleton tables:
  - `app_settings`: `id='global'/'1'`, delivery toggle, radius, coordinates, rating threshold.
  - `restaurant_settings`: `id=1`, online status, prep time, auto-reject, hours, min order.
- Batching reads restaurant coordinates from `app_settings` (`join_batch` RPC).
- This must become one row per restaurant.

### Payments

- Per-restaurant Razorpay keys already exist in `restaurant_payment_settings`.
- But `resolveRazorpayCredentials()` explicitly rejects any tenant that is not the deployment tenant (`src/lib/razorpayCredentials.ts:88-93`).
- Credential caches are single-entry.
- The webhook resolves "the" deployment tenant and secret (`src/app/api/webhook/razorpay/route.ts:27`), so one deployment cannot securely process two restaurants.
- Checkout uses `NEXT_PUBLIC_RAZORPAY_KEY_ID`, a deployment-level value.

### Riders

- `riders` is global to the deployment, with no restaurant link.
- `rider_settlements` is unique on `(rider_id, week_start)` — one settlement per rider per week across everything.
- `deliver_order`, `record_rider_location`, and rider order writes do not verify a restaurant relationship.
- Push notifications broadcast to all riders.

### RLS and isolation

- RLS is enabled almost everywhere, but the server uses `service_role`, which bypasses it.
- Catalog tables (`menu_items`, `categories`, `offers`, etc.) have anonymous `SELECT USING(true)` policies.
- Therefore isolation today is not enforced by the database; it is implicit because there is only one tenant. In a shared DB, a single missing filter becomes a cross-tenant leak.

### Branding, plans, onboarding

- Branding is entirely env-driven (`NEXT_PUBLIC_RESTO_*` via `config/restaurant.ts`), used in layout, header, hero, checkout, manifest, print, Electron, Capacitor.
- Plans are static (`src/lib/plans.ts`), license checks call a central service keyed by `NEXT_PUBLIC_RESTO_ID` (`src/lib/license.ts`).
- Onboarding is manual: `src/app/setup`, `provisionRestaurant`, `docs/clone-config.sql`, `scripts/clone.mjs`, then a separate Supabase project + deployment per restaurant.

### Orders and RPCs

- `create_order_with_items` stamps `restaurant_id` from the request payload (nullable), with global idempotency uniqueness.
- `join_batch` / `join_batch_held_pair` can combine orders with no tenant check.
- `auto_reject_expired_orders` reads the single `restaurant_settings` row.
- `enforce_rider_active_cap` counts a rider's active orders globally.
- `settle_rider_week` writes a global weekly settlement.

## 3. What actually breaks

1. **Tenant resolution** must move from env to host/session.
2. **Auth** must move from one password to accounts + memberships, while keeping a legacy path.
3. **Every tenant table** needs `restaurant_id` and every query needs a tenant filter.
4. **Global unique constraints** must become per-tenant:
   - `orders.idempotency_key`
   - `offers_one_active_per_type_key`
   - `rider_settlements (rider_id, week_start)`
   - `restaurant_settings` singleton
   - `app_settings` singleton semantics
5. **RPCs** need tenant validation and ownership checks:
   - menu items must belong to the order's restaurant;
   - batches must not mix restaurants;
   - riders must be linked to the order's restaurant;
   - auto-reject must loop per restaurant;
   - settlements must be per restaurant.
6. **Payments/webhooks** need per-order tenant resolution and per-tenant secrets.
7. **Riders** need M:N restaurant links, invite/approval, and filtered offers/notifications.
8. **Settings** need to be per tenant, not two global singletons.
9. **Storage** paths must include `restaurant_id`.
10. **Cron** scans must be tenant-aware and paginated.
11. **Branding/manifest/print** must read tenant data instead of env.
12. **License** must read the tenant's plan locally, not a central service keyed by one env ID.
13. **Onboarding** must become self-service instead of a filesystem clone.

## 4. Recommended model

### Core

- One Next.js deployment, one Supabase project.
- `restaurants` = tenants.
- Host resolution: `{slug}.platform.com` or verified custom domain.
- `NEXT_PUBLIC_RESTO_ID` remains only as a legacy fallback for the current clone.
- Tenant is resolved server-side from the host; never trusted from client input.

### Identity

```
accounts
restaurant_members (account_id, restaurant_id, role)
platform_admins
```

- One owner can own multiple restaurants.
- Staff can work at multiple restaurants.
- Legacy password login maps to the bootstrap tenant until migrated.
- Rider identity stays global; restaurant access is a separate link table.

### Riders

```
riders (global person)
restaurant_rider_links (rider_id, restaurant_id, status)
restaurant_rider_invites (code, restaurant_id, expiry, uses)
```

- Owner generates a code; rider redeems it; owner approves.
- Rider receives offers only for restaurants with an active link.
- Settlements are per restaurant.

### Customers

- Keep `customers.phone` globally unique (one person, one identity).
- Scope orders, ratings, and addresses by restaurant.
- Never show a restaurant a customer's global order count across other restaurants.

### Payments

- Keep each restaurant's own Razorpay account. This is the simplest legal model; the platform never holds customer funds.
- Resolve credentials by `order.restaurant_id`.
- Razorpay order notes carry `restaurant_id` and `order_id`.
- Webhook: parse body → find order → resolve tenant → load that tenant's secret → verify signature.
- Platform subscription billing (the $40 plan) is a separate flow and needs its own Razorpay account/webhook.

### Plans and branding

- Keep `plan_id`, `plan_expiry`, `active` on `restaurants`.
- Add `branding_mode` (`platform` or `restaurant`) and plan metadata (`whiteLabel`, `customDomain`).
- Paid plan → restaurant branding. Lower tier → platform branding with the restaurant named as merchant.
- Custom domains are manual in v1; subdomains first.
- Decide currency: the existing system is INR/IST; `$40` implies USD. That is a business decision, not just code.

### Settings

- `restaurant_settings` becomes one row per restaurant and owns delivery, hours, coordinates, radius, prep time, rating threshold.
- `app_settings` becomes platform defaults only.

### Orders

- Add `channel` (`web|pos|app|qr|aggregator`) and `order_type` (`delivery|pickup|dine_in|curbside`) now.
- QR/curbside UI can come later without another schema migration.

## 5. Recommended build order

### Phase 1 — Tenancy foundation (additive, no behavior change)

- Add nullable `restaurant_id` columns to the missing tables.
- Add `accounts`, `restaurant_members`, `platform_admins`, `restaurant_rider_links`, `restaurant_rider_invites`.
- Add `restaurants.slug`, `custom_domain`, `branding_mode`, `status`, `timezone`, `currency`.
- Add `orders.channel`, `orders.order_type`.
- Backfill only when the DB has exactly one restaurant.
- Add host parser and tenant resolver with legacy env fallback.
- Regenerate DB types.
- **Acceptance:** migration is idempotent on a disposable DB; app behavior unchanged.

### Phase 2 — Config, menu, storefront

- Move per-tenant settings into `restaurant_settings`.
- Scope menu/category/offer queries by tenant.
- Serve storefront from the resolved tenant.
- Prefix image uploads with `restaurant_id`.
- Revoke anonymous catalog reads after server-side reads are in place.
- **Acceptance:** two hosts show two menus; no anon cross-tenant catalog access.

### Phase 3 — Accounts and memberships

- Email+password accounts, signup, memberships, roles.
- `requireTenantAdmin()` replaces scattered `verifyAdminSession()` + `getDeploymentTenantId()` pairs.
- Legacy password login still works for the bootstrap tenant.
- Platform admin page for plans/suspension.
- Rider invite/approval flow.
- **Acceptance:** owner signup works; owner A cannot access tenant B; rider joins by code.

### Phase 4 — Orders, payments, riders, cron

- Tenant-scope order creation, RPCs, rider assignment, settlements.
- Per-tenant Razorpay credentials and webhook routing.
- Tenant-aware cron/reconciliation.
- Make `restaurant_id` `NOT NULL` and swap global unique constraints for composite ones after a backup.
- Cross-tenant isolation tests.
- **Acceptance:** A's orders/rider/money cannot touch B's.

### Phase 5 — Plan gating and branding

- Plan metadata and `branding_mode`.
- Storefront/manifest/print branding.
- Custom domain handling.
- Onboarding checklist.
- **Acceptance:** paid tenant sees its brand; lower tier sees platform brand.

## 6. Risk and effort

- **Biggest risk:** a missed tenant filter. The server uses `service_role`, so the database will not save you. Every query must be scoped, and isolation tests are mandatory.
- **Second risk:** webhooks and refunds. One wrong secret lookup can verify the wrong tenant's payment.
- **Third risk:** existing clones. Each has its own Supabase project; moving them into one DB needs an export/import path. Keeping clones as legacy is fine, but they cannot join the rider pool.
- **Fourth risk:** subscription billing for the $40 plan is not designed yet. Plan assignment can be manual during the MVP.
- **Effort:** this is weeks, not days. A realistic MVP is roughly 4–6 weeks of focused work for one experienced developer, plus hardening. The order/dispatch/settlement domain logic is already built; the tenancy/auth/routing rewrite is the cost.
- **Tests:** many existing unit tests mock `getDeploymentTenantId`; they will need updates. The E2E smoke suite should stay green throughout.

## 7. Direct answers

- **Is the model right?** Yes, as white-label SaaS. Drop the "universal marketplace app" idea. Keep plan-gated branding, restaurant-owned Razorpay, and a shared rider pool.
- **Should the POS be the account?** No. Make accounts global and restaurants memberships. Otherwise an owner with two restaurants is impossible.
- **Should riders belong to a POS?** No. Make riders global and link them to many restaurants with owner approval.
- **Can the project be forked?** Yes. The domain logic is the valuable part; the single-tenant plumbing is what gets replaced.
- **What should be built first?** Schema + tenant resolution + accounts. Do not start with branding or a marketplace UI.
