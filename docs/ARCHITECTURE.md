# Architecture

`go4bite` is a clone-per-restaurant ordering stack. One clone serves one restaurant from one Next.js deployment and one Supabase project. The same codebase exposes a customer menu, an owner dashboard, a rider app, and the APIs those surfaces depend on.

The codebase separates concerns by location:

| Layer | Responsibility | Location |
|-------|----------------|----------|
| Server Actions | Mutations, auth, pricing, order lifecycle, business rules | [`src/app/actions/`](../src/app/actions/) |
| App Router | Pages, layouts, route handlers | [`src/app/`](../src/app/) |
| Components | Customer, admin, rider, and tracking UI | [`src/components/`](../src/components/) |
| Infrastructure | Supabase, Razorpay, Maps, licensing, fees, rate limits | [`src/lib/`](../src/lib/) |
| Shared types | Database, order, payment, menu shapes | [`src/types/`](../src/types/) |
| Schema | Canonical data model and RPCs | [`supabase/migrations/`](../supabase/migrations/) |

## Runtime topology

```text
Customer browser ─┐
Owner browser ────┼──> Next.js App Router ──> Supabase Postgres (RLS)
Electron shell ───┤         │
Rider APK ────────┘         ├──> Razorpay (orders, capture, refunds, webhooks)
(Capacitor WebView)         ├──> Google Maps (routes, ETA, polylines, map UI)
                            ├──> Central license database
                            └──> /api/cron/* (Vercel Cron)
```

| Component | Runtime | Notes | Code |
|-----------|---------|-------|------|
| Next.js app | Vercel, or Electron's bundled standalone server | SSR pages, Server Actions, API routes | [`next.config.ts`](../next.config.ts) |
| Supabase | Managed Postgres | Schema, RLS, RPCs, optional Realtime | [`src/lib/supabase.ts`](../src/lib/supabase.ts) |
| Supabase admin client | Server only | Service key, bypasses RLS | [`src/lib/supabaseAdmin.ts`](../src/lib/supabaseAdmin.ts) |
| Razorpay | External | Order creation, payment capture, webhooks, refunds | [`src/lib/razorpay.ts`](../src/lib/razorpay.ts) |
| Google Maps | External | Distance, duration, encoded routes | [`src/lib/distance.ts`](../src/lib/distance.ts) |
| License service | External Supabase | Plan state fetched from central `restaurants` row | [`src/lib/license.ts`](../src/lib/license.ts) |
| Vercel Cron | Vercel | Scheduled recovery and reconciliation | [`vercel.json`](../vercel.json) |
| Electron | Desktop | Owner dashboard, tray, bell, receipt printing | [`electron/main.js`](../electron/main.js) |
| Capacitor | Android WebView | Rider app plus native location foreground service | [`capacitor.config.ts`](../capacitor.config.ts) |

Tracking and admin lists are poll-driven. The tracker calls a rate-limited server reader every 10 seconds; the admin layout polls confirmed, cancelled, and auto-completed orders. Realtime is not the source of truth for these views.

## Request and order flow

Order statuses are defined in [`src/types/payment.ts`](../src/types/payment.ts): `created`, `confirmed`, `preparing`, `ready`, `awaiting_pickup_otp`, `out_for_delivery`, `delivered`, `cancelled`. Payment statuses are `pending`, `paid`, `failed`, `requires_refund`, `refund_processing`, `refunded`.

1. **Menu read.** `/` renders a server component that loads menu data through the anonymous Supabase client and a short-lived cache ([`src/app/page.tsx`](../src/app/page.tsx), [`src/lib/homeMenu.ts`](../src/lib/homeMenu.ts)).
2. **Checkout bootstrap.** `/checkout` loads restaurant coordinates and delivery-fee configuration, then renders the client form ([`src/app/checkout/page.tsx`](../src/app/checkout/page.tsx), [`src/components/CheckoutForm.tsx`](../src/components/CheckoutForm.tsx)).
3. **Server quote.** `quoteOrder` validates input, checks the license, rate-limits by IP, reloads menu prices, and recomputes fees, distance, offers, and tax server-side ([`orderActions.ts`](../src/app/actions/orderActions.ts)). Client totals are never trusted.
4. **Order intent.** `createOrder` writes the order and its items atomically through the `create_order_with_items` RPC. Online orders start as `created` with payment `pending`; COD orders start as `confirmed` and are gated by `NEXT_PUBLIC_ENABLE_COD`. It also issues an httpOnly customer capability cookie ([`orderActions.ts`](../src/app/actions/orderActions.ts)).
5. **Online payment.** `generateRazorpayOrder` resolves the tenant's Razorpay credentials and creates or reuses a provider order. The browser opens Razorpay Checkout, then `verifyPaymentSignature` validates the signature, captures status, and exact amount ([`orderActions.ts`](../src/app/actions/orderActions.ts)).
6. **Webhook.** `/api/webhook/razorpay` verifies `x-razorpay-signature`, claims the stable `x-razorpay-event-id` in a ledger, then dispatches to the event handlers. Duplicate and in-flight events are acknowledged without double processing ([`route.ts`](../src/app/api/webhook/razorpay/route.ts), [`src/lib/webhookHandlers.ts`](../src/lib/webhookHandlers.ts)).
7. **Owner lifecycle.** `acceptOrder` moves `confirmed` to `preparing`, sets a prep deadline, mints a pickup code, and notifies riders. `markFoodReady` moves `preparing` to `ready`. `dispatchOrder` calls `dispatch_pickup_order`, which moves `ready` to `out_for_delivery`, records pickup proof, and closes the code ([`ownerActions.ts`](../src/app/actions/ownerActions.ts), [`20261101000002_order_pickup_codes.sql`](../supabase/migrations/20261101000002_order_pickup_codes.sql)). The schema also defines `awaiting_pickup_otp`; the current owner-dispatch path writes `out_for_delivery` directly.
8. **Rider lifecycle.** Riders log in, see offers, accept an order with a guarded first-come update, read the pickup code while the order is `preparing` or `ready`, and deliver only after pickup proof and a GPS arrival check within tolerance. Delivery goes through the `deliver_order` RPC, which updates status and settles earnings ([`riderActions.server.ts`](../src/app/actions/riderActions.server.ts)).
9. **Tracking.** `/track/order/[id]` polls `getOrderTrackingData`, which requires the customer session to own the order and returns the order, DB server time, rider location, and cancel-window metadata ([`src/app/actions/trackActions.ts`](../src/app/actions/trackActions.ts), [`src/app/track/order/[id]/page.tsx`](../src/app/track/order/[id]/page.tsx)).
10. **Cancellation and refunds.** `cancelOrder` computes the cancellation stage and refund amount; refund execution and recovery are handled by admin actions and scheduled cron routes ([`orderActions.ts`](../src/app/actions/orderActions.ts), [`src/app/actions/ownerActions.ts`](../src/app/actions/ownerActions.ts)).

Rider location enters through the Server Action `updateLocation`, used inside the WebView, or `/api/rider/location`, used by the native foreground service. Both authenticate a rider JWT, validate coordinates, and throttle writes to 12 per minute ([`src/app/api/rider/location/route.ts`](../src/app/api/rider/location/route.ts)).

Status transitions are guarded updates or RPCs, not free-form writes:

| Status | Entered by |
|--------|------------|
| `created` | Online `createOrder`, before payment |
| `confirmed` | COD `createOrder`, or verified online payment/webhook |
| `preparing` | `acceptOrder` |
| `ready` | `markFoodReady` |
| `awaiting_pickup_otp` | Defined in schema and types; not written by the current owner-dispatch path |
| `out_for_delivery` | `dispatch_pickup_order` RPC after pickup-code handshake |
| `delivered` | `deliver_order` RPC for rider deliveries; `markDeliveredByOwner` only for riderless orders |
| `cancelled` | `cancelOrder`, owner rejection, or automated timeout/reconciliation |

## API surface

| Route | Purpose | Authorization |
|-------|---------|---------------|
| [`/api/webhook/razorpay`](../src/app/api/webhook/razorpay/route.ts) | Payment/capture/refund events | Razorpay signature plus event-ID ledger |
| [`/api/rider/location`](../src/app/api/rider/location/route.ts) | Native foreground location writes | Rider bearer JWT |
| [`/api/health`](../src/app/api/health/route.ts) | Liveness and configuration degradation | Public |
| [`/api/version`](../src/app/api/version/route.ts) | Deployed build ID for stale-bundle detection | Public |
| [`/api/cron/*`](../src/app/api/cron/) | Refund recovery, payment reconciliation, return SLA, webhook-ledger reconciliation, stuck-order completion | `CRON_SECRET` |

## Surfaces

| Surface | Routes | Purpose | Entry point |
|---------|--------|---------|-------------|
| Customer menu | `/` | Menu, cart, restaurant state | [`src/app/page.tsx`](../src/app/page.tsx) |
| Customer checkout | `/checkout`, `/checkout/success` | Address, quote, payment, confirmation | [`src/app/checkout/page.tsx`](../src/app/checkout/page.tsx) |
| Customer tracking | `/track`, `/track/[phone]`, `/track/order/[id]` | Order list, live status, rider map, cancel/help | [`src/app/track/order/[id]/page.tsx`](../src/app/track/order/[id]/page.tsx) |
| Admin | `/admin/*` | Orders, menu, offers, reports, riders, settlements, plan, settings, cancellations, ratings | [`src/app/admin/layout.tsx`](../src/app/admin/layout.tsx) |
| Admin login | `/admin/login` | Password login plus license lock screen | [`src/app/admin/login/page.tsx`](../src/app/admin/login/page.tsx) |
| Rider | `/rider/login`, `/rider/dashboard` | Login, offers, active trip, pickup code, delivery | [`src/app/rider/login/page.tsx`](../src/app/rider/login/page.tsx) |
| Internal setup | `/setup` | Local onboarding and menu import | [`src/app/setup/page.tsx`](../src/app/setup/page.tsx) |

Wrappers change the host, not the surface:

- **Capacitor** loads the deployed rider URL in a WebView. `CAPACITOR_SERVER_URL` supplies the origin, and the app ID/name are env-driven ([`capacitor.config.ts`](../capacitor.config.ts)).
- **Electron** loads `/admin/orders` either from a remote URL or from its own bundled Next.js standalone server. It adds tray state, an always-on-top bell window, and receipt-printing IPC ([`electron/main.js`](../electron/main.js)).
- The rider APK also calls `/api/rider/location` from native code so location updates continue while the WebView is backgrounded.

## Deployment model

- **One clone, one restaurant.** Copy the repo, point it at a dedicated Supabase project, set its env, deploy it, and optionally build its own installations. This is documented in [`README.md`](../README.md) and [`docs/DEPLOY-CHECKLIST.md`](./DEPLOY-CHECKLIST.md).
- **Identity is environment-driven.** `NEXT_PUBLIC_RESTO_ID` must match the clone's `restaurants.restaurant_id` row. `NEXT_PUBLIC_RESTO_NAME`, `NEXT_PUBLIC_ALLOWED_ORIGINS`, Supabase keys, Razorpay keys, Maps keys, and license settings are all per clone ([`.env.example`](../.env.example)).
- **Schema is restaurant-neutral.** Migrations never carry names, coordinates, or seeds. Per-clone rows, coordinates, delivery radius, and tenant backfills are applied manually through [`docs/clone-config.sql`](./clone-config.sql).
- **Vercel** hosts the web app in region `bom1`. `vercel.json` schedules refund recovery, payment reconciliation, return SLA, and webhook-ledger reconciliation. A stuck-order completion route also exists under `/api/cron/complete-stuck-orders` ([`vercel.json`](../vercel.json), [`src/app/api/cron/`](../src/app/api/cron/)).
- **Electron** builds a local standalone server when `NEXT_OUTPUT=standalone`. Packaged installs never receive `.env`; owners supply an `env.json` in the per-user data directory ([`next.config.ts`](../next.config.ts), [`electron/main.js`](../electron/main.js)).
- **Rider APK** is a Capacitor shell pointed at the clone's deployed `/rider/login`; it is not an offline standalone app.
- **Future multi-tenancy.** Tenant keys already exist: orders carry `restaurant_id`, payment credentials resolve per tenant, and RPCs accept restaurant-scoped rows. The current deployment still assumes one tenant, enforced by `NEXT_PUBLIC_RESTO_ID` matching in credential resolution ([`src/lib/razorpayCredentials.ts`](../src/lib/razorpayCredentials.ts)).

## Boundaries and constraints

- **Server-only secrets.** The Supabase secret key, Razorpay key secret and webhook secret, JWT secrets, `CRON_SECRET`, and setup token must never reach the browser. `supabaseAdmin` is documented for Server Actions and API routes only ([`src/lib/supabaseAdmin.ts`](../src/lib/supabaseAdmin.ts)).
- **RLS vs. admin client.** Public reads use the anonymous client and RLS; privileged reads and mutations use the service-role client after an explicit auth check.
- **Three auth models.** Admin sessions are role-scoped HS256 cookies verified in the proxy and rechecked server-side, with a server-side token epoch for revocation ([`src/proxy.ts`](../src/proxy.ts), [`src/lib/auth.ts`](../src/lib/auth.ts)). Riders use a 7-day JWT cookie or bearer token checked against `is_active` and `token_version`. Customers use a capability JWT scoped to the order IDs that browser created, not a proven phone number.
- **Tenant isolation.** `NEXT_PUBLIC_RESTO_ID` resolves a deployment tenant; payment calls reject mismatched order tenants. New schema work must preserve `restaurant_id`-style keys and must not assume exactly one restaurant forever.
- **Origins and CSP.** Production Server Action origins come from `NEXT_PUBLIC_ALLOWED_ORIGINS` plus Vercel's production URL; development adds localhost and LAN origins. Rider routes get a relaxed CSP for the Capacitor WebView, and `/api/rider/*` gets a narrow CORS origin ([`next.config.ts`](../next.config.ts)).
- **License gate.** `active` and `grace` allow ordering; `locked` refuses new orders; `fail_open` is time-bounded, and an unconfigured license fails closed in production unless explicitly opted out. Admin login performs a fresh check ([`src/lib/license.ts`](../src/lib/license.ts)).
- **Cron authorization.** Cron routes require `CRON_SECRET` through a bearer or `x-cron-secret` header. A missing secret returns 503 and degrades `/api/health` instead of silently skipping work ([`src/lib/cronAuth.ts`](../src/lib/cronAuth.ts), [`src/app/api/health/route.ts`](../src/app/api/health/route.ts)).
- **Action contract.** Server Actions return `{ success, data?, error? }`. Components call actions; they do not embed business rules. Actions own validation, authorization, idempotency, rate limits, and state transitions.
- **Rate limits.** Order creation and quoting are limited by phone and IP; tracking reads, rider location writes, pickup-code reads, and payment verification are each limited separately.
- **Setup exposure.** `/setup` only renders outside production, outside Vercel, with a non-default `SETUP_TOKEN` ([`src/lib/setupGate.ts`](../src/lib/setupGate.ts)).
- **Verification gates.** `npm run verify:static` enforces template and safety invariants; lint, unit tests, build, and Playwright form the deployment gate described in [`AGENTS.md`](../AGENTS.md).
