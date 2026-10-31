# Architectural Decision Record: Settings Architecture & Consolidation

**Date:** 2026-09-27  
**Status:** Accepted (Item A4 in GOAL.md)

## Context

Settings and configuration in RestoLoop were evaluated for consolidation across:
1. Restaurant identity branding (`config/restaurant.ts`)
2. Store coordinates and validation (`src/lib/validation.ts`)
3. Delivery fees, distance slabs, and rider bonuses (`src/lib/pricing.ts`)
4. Dynamic operational settings (`restaurant_settings` Supabase table)

## Decision: Intentional 4-Tier Split

Rather than forcing these heterogeneous concerns into a single monolithic config file, RestoLoop intentionally maintains a 4-tier separation:

| Tier | File / Location | Scope | Purpose |
|------|-----------------|-------|---------|
| **1. Public Identity** | `config/restaurant.ts` | Client + Server (Public) | Read `NEXT_PUBLIC_RESTO_*` for customer-facing branding (name, tagline, phone, city, hero image). Safe for client bundles. |
| **2. Geolocation Bounds** | `src/lib/validation.ts` (`getRestoCoordinates`) | Server + Validated Client | Strictly validates and parses `NEXT_PUBLIC_RESTO_LAT` and `NEXT_PUBLIC_RESTO_LNG`, throwing early if unconfigured to prevent corrupted orders. |
| **3. Pricing & Economics** | `src/lib/pricing.ts` | Server Logic | Reads `DELIVERY_FEE_*` and `BONUS_*` env vars. Kept server-side to avoid leaking delivery fee algorithms and rider bonus formulas to client bundles. |
| **4. Operational State** | Database table `restaurant_settings` + `app_settings` (row `id='global'`) | Dynamic DB State | `app_settings` (row `id='global'`) holds `delivery_enabled` + `max_delivery_radius` — the single canonical delivery switch (spec 2026-10-02 D1). `restaurant_settings.online_status` is retired from application code; column retained for history. Remaining operational state (prep time, auto-reject, min order, hours) stays in `restaurant_settings` and is updated dynamically without redeploys. |
| **5. Owner-Private Business Identity** | Database table `public.restaurant_profile` (RLS on, zero policies → service-role only) | Settings UI read/write only | Owner-kept business/tax fields (name, email, phone, address, city, state, pincode, gstin, fssai_license, iso_license) stored for the owner's records; surfaced only in `/admin/settings?tab=info` via `getRestaurantProfile`/`saveRestaurantProfile`. No other consumer (enforced by gate A6). Mirrors `restaurant_payment_settings` service-role shape. |

## Rationale & Safety

- **Security & Bundle Hygiene:** Combining `src/lib/pricing.ts` into `config/restaurant.ts` would force server-only pricing and bonus environment variables into the client bundle or break SSR boundary assumptions.
- **API Stability:** Hundreds of unit and integration tests import `getRestoCoordinates()` from `@/lib/validation` and `calculateDeliveryFee()` from `@/lib/pricing`. Keeping these modular entrypoints prevents breaking contract regressions.
- **Clone Neutrality:** All static configs are 100% environment-driven (`.env.example` documents all keys), satisfying the zero-hardcoded-restaurant template requirement.
- **Owner-Private Isolation:** `restaurant_profile` is service-role only because `public.restaurants` is world-readable (`USING (true)`); storing GSTIN/email there would leak to the anon key. Keeping it isolated ensures the Information tab persists without ever surfacing outside Settings.
