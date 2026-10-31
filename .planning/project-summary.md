# Go4bite — Comprehensive Project Summary

## 1. PROJECT OVERVIEW

**Go4bite** is a full-stack restaurant ordering and delivery platform built for a real restaurant in Gaya (Gayaji, India) that has served the city for 70+ years. The platform supports three distinct user personas:

- **Customers** — Browse menu, add items to cart, place orders with online payment (Razorpay) or Cash on Delivery, track orders in real-time with live rider location on a map
- **Restaurant Owner/Admin** — Full dashboard for order lifecycle management (accept > prepare > mark ready > dispatch), menu management, rider management, reporting/analytics, offer/promotion creation, settlement payouts, and a native Electron desktop app with audio/visual new-order alerts (bell system)
- **Riders/Delivery Personnel** — Web-based and Capacitor-native mobile app for login, accepting orders, live location tracking (with background foreground service on Android), batch delivery support, earnings dashboard with daily/weekly views, nightly bonus progress tracking, and settlement history

---

## 2. TECH STACK

### Frontend
| Technology | Version | Purpose |
|------------|---------|---------|
| **Next.js** | 16.2.6 | App Router (React framework), SSR/SSG, API routes |
| **React** | 19.2.4 | UI library |
| **React DOM** | 19.2.4 | DOM rendering |
| **TypeScript** | ^5 | Type-safe codebase, strict mode enabled |
| **Tailwind CSS** | 4.3.0 | Utility-first CSS with `@tailwindcss/postcss` |
| **Framer Motion** | 12.41.0 | Animations (menu grid layout transitions, floating cart, bell notification) |
| **Lucide React** | 1.7.0 | Icon library |
| **clsx** | 2.1.1 | Conditional class merging |
| **tailwind-merge** | 3.5.0 | Tailwind class conflict resolution |

### Backend
| Technology | Version | Purpose |
|------------|---------|---------|
| **Next.js Server Actions** | 16.2.6 | All business logic: orders, auth, rider ops, settlements, reports |
| **Supabase** (`@supabase/supabase-js`) | 2.101.1 | PostgreSQL database, real-time subscriptions, storage |
| **Razorpay** (`razorpay`) | 2.9.6 | Payment gateway (UPI, cards, netbanking) |
| **jose** | 6.2.2 | JWT signing/verification (HS256) |
| **bcryptjs** | 3.0.3 | Rider password hashing (10 rounds) |
| **pg** | 8.20.0 | Direct PostgreSQL connectivity |
| **dotenv** | 17.4.0 | Environment variable loading |

### Database
| Technology | Details |
|------------|---------|
| **PostgreSQL** (via Supabase) | Full relational schema with 18+ tables |
| **Row Level Security (RLS)** | Enabled on orders, riders, rider_locations, offers, rider_settlements |
| **PL/pgSQL Functions** | `deliver_order`, `create_order_with_items`, `increment_rider_settlement`, `auto_reject_expired_orders` |
| **24 migrations** | Versioned schema evolution from April to June 2026 |

### Mobile (Rider App)
| Technology | Version | Purpose |
|------------|---------|---------|
| **Capacitor** | 6.0.0 | Cross-platform native shell (Android) |
| **@capacitor/android** | 6.0.0 | Android platform support |
| **Native LocationSync Plugin** | Custom Java | Android foreground service for background GPS tracking |
| **Web Geolocation API** | Browser native | Fallback for non-native environments |

### Desktop (Owner App)
| Technology | Version | Purpose |
|------------|---------|---------|
| **Electron** | 42.1.0 | Desktop wrapper for admin dashboard |
| **electron-builder** | 26.8.1 | Windows NSIS installer packaging |
| **Native Notifications** | Electron API | Critical-order desktop alerts |

### Testing
| Technology | Version | Purpose |
|------------|---------|---------|
| **Vitest** | 4.1.2 | Unit + integration tests (750+ tests in workspace) |
| **@testing-library/react** | 16.3.2 | React component testing |
| **@testing-library/jest-dom** | 6.9.1 | DOM matchers |
| **jsdom** | 29.0.1 | Browser environment simulation |
| **Playwright** (`@playwright/test`) | 1.59.1 | E2E tests (6 spec files) |
| **@vitejs/plugin-react** | 6.0.1 | JSX transform for tests |

### Linting & Quality
| Technology | Details |
|------------|---------|
| **ESLint** | v9 with `eslint-config-next` (core-web-vitals + typescript rules) |
| **TypeScript strict** | `"strict": true` in tsconfig, no `any` types enforced |

### Deployment
| Platform | Details |
|----------|---------|
| **Vercel** | Primary hosting (`go4bite.vercel.app`) |
| **Supabase** | Managed PostgreSQL + storage |
| **Electron** | Desktop app via electron-builder (NSIS) |

---

## 3. ARCHITECTURE

### Directory Structure & Purpose

```
go4bite/
├── src/
│   ├── app/                        # Next.js App Router (pages + API routes)
│   │   ├── actions/                # 13 Server Actions (source of truth for all business logic)
│   │   │   ├── adminActions.ts     # Order status/Payment transitions, menu CRUD, image uploads
│   │   │   ├── authActions.ts      # Admin login/logout with JWT + timing-safe password compare
│   │   │   ├── distanceActions.ts  # Google Maps Routes API (Directions V2) integration
│   │   │   ├── menuActions.ts      # Public menu data fetching
│   │   │   ├── offerActions.ts     # Discount/free-delivery offer CRUD with overlap prevention
│   │   │   ├── orderActions.ts     # Order creation (DB-first atomic), Razorpay payment flow
│   │   │   ├── ownerActions.ts     # Accept/ready/dispatch, refunds, weekly payouts, settings
│   │   │   ├── reportActions.ts    # Daily/weekly revenue analytics with IST timezone
│   │   │   ├── riderActions.ts     # Rider auth, accept/deliver/start-ride, location updates, stats
│   │   │   ├── riderManagementActions.ts  # Admin rider CRUD (create, deactivate, reset password)
│   │   │   ├── settlementActions.ts       # Weekly settlements with atomic RPC increment
│   │   │   ├── settingsActions.ts
│   │   │   └── trackActions.ts     # Customer order tracking with JWT session verification
│   │   ├── admin/                  # Admin dashboard pages
│   │   │   ├── orders/             # Order management dashboard
│   │   │   ├── menu/               # Menu CRUD
│   │   │   ├── reports/            # Revenue analytics
│   │   │   ├── offers/             # Promotion management
│   │   │   ├── riders/             # Rider management
│   │   │   ├── settlements/        # Payout history
│   │   │   ├── cancelled-orders/   # Cancelled orders with help messages
│   │   │   └── login/              # Admin authentication
│   │   ├── rider/                  # Rider web app
│   │   │   ├── login/              # Rider authentication
│   │   │   └── dashboard/          # Rider dashboard (orders, earnings, location)
│   │   ├── checkout/               # Customer checkout page + success page
│   │   ├── track/                  # Order tracking pages (by phone/[id])
│   │   ├── api/                    # API routes
│   │   │   ├── webhook/razorpay/   # Razorpay webhook handler (payment.captured/failed)
│   │   │   └── rider/location/     # Native foreground service GPS sync endpoint
│   │   ├── page.tsx                # Public menu page (category tabs, menu grid, floating cart)
│   │   ├── layout.tsx              # Root layout (Inter font, Razorpay checkout script)
│   │   └── globals.css             # Tailwind + custom design tokens
│   ├── components/
│   │   ├── admin/                  # Admin UI components (OrderDashboard, MenuManagement, Reports, etc.)
│   │   ├── owner/                  # Owner-specific components (BellNotification, PrepTimer, RiderPanel, etc.)
│   │   ├── rider/                  # Rider UI components (OrderBroadcast, BonusProgress, WeeklyChart, etc.)
│   │   ├── MenuItemCard.tsx        # Menu item card with animated add/remove
│   │   ├── OrderTracker.tsx        # Live order tracking with map, ETA, status progression
│   │   ├── FloatingCart.tsx        # Animated sticky cart with item count/total
│   │   ├── Header.tsx, Hero.tsx    # Page chrome
│   │   └── CategoryTabs.tsx        # Menu category filter
│   ├── lib/                        # Infrastructure & utilities
│   │   ├── auth.ts                 # JWT verification for admin, rider, and customer sessions
│   │   ├── distance.ts             # ETA calculation from Google Maps duration
│   │   ├── offers.ts               # Offer application engine (discount % + free delivery + threshold)
│   │   ├── pricing.ts              # Delivery fee slabs, rider earnings (dead miles), nightly bonus
│   │   ├── rateLimit.ts            # In-memory sliding window rate limiter
│   │   ├── razorpay.ts             # Razorpay SDK initialization
│   │   ├── redaction.ts            # PII redaction (phone masking in production)
│   │   ├── supabase.ts             # Public Supabase client (anon key)
│   │   ├── supabaseAdmin.ts        # Service role client (bypasses RLS for server-side ops)
│   │   ├── validation.ts           # UUID validation, menu item ID validation, resto coordinates
│   │   ├── logger.ts               # Structured logging wrapper
│   │   └── weekRange.ts            # ISO week calculation utilities
│   ├── hooks/
│   │   ├── useCart.ts              # Cart state with localStorage persistence
│   │   ├── useMenu.ts              # Menu data fetching with category filter
│   │   └── useBackgroundLocation.ts # Native Capacitor + web geo dual-mode location tracking
│   ├── types/
│   │   ├── database.types.ts       # Auto-generated Supabase DB types (18+ tables, full Row/Insert/Update)
│   │   ├── menu.ts                 # MenuItem, CartItem, Category types
│   │   ├── orders.ts               # OrderRecord, OrderSummary with JSONB item normalization
│   │   └── payment.ts              # Razorpay callback types, payment status types
│   └── tests/
│       ├── unit/                   # Unit tests: lib/, actions/, hooks/, components/
│       ├── integration/            # Integration tests: cod/ (Cash on Delivery flows)
│       └── e2e/                    # E2E tests (Playwright): cod-happy-path, cod-cancel-window, 
│                                   #   discount-offer, offer-scenarios, route-audit, settlement-flow
├── supabase/
│   └── migrations/                 # 24 versioned SQL migration files
├── electron/                       # Electron desktop app for owner
│   ├── main.js                     # Window management, tray, bell popup, IPC, server lifecycle
│   ├── preload.js                  # Context bridge
│   └── bell.html                   # New-order bell popup UI
├── scripts/                        # Utility scripts (seed, migration, tunnel, etc.)
└── .planning/                      # Read-only reference docs (ETA specs, security audits, etc.)
```

### Key Architecture Decisions

1. **Server Actions as Source of Truth** — All mutations go through Next.js Server Actions (`'use server'`), not client-side API calls. Every action returns `{ success: boolean, data?: T, error?: string }`.

2. **DB-First Order Creation** — Orders are saved to Supabase via an atomic `create_order_with_items` RPC function BEFORE any payment is initialized. This prevents orphaned payments.

3. **Dual Supabase Clients** — `supabase.ts` (anon key, RLS-enforced) for public reads; `supabaseAdmin.ts` (service role, bypasses RLS) for server-side mutations exclusively in Server Actions.

4. **Three JWT Session Types** — Admin (24h, HTTP-only cookie), Rider (7d, token-based for Capacitor), Customer (7d, HTTP-only cookie set at order creation).

5. **Dual-Mode Rider Location** — Capacitor native foreground service on Android for background GPS; Web Geolocation API watch as fallback for browser environments.

---

## 4. FEATURES

### Customer Features
- **Menu Browsing** — Category tabs (Starters, Main Course, Breads, Rice, Beverages, Desserts), image-rich menu grid with availability toggles, animated layout transitions (Framer Motion)
- **Cart** — localStorage-persisted cart, floating sticky cart button with live total, quantity +/- controls
- **Checkout** — Name, phone, delivery address form; Google Maps Routes API distance calculation; server-side price validation (prevents client-side tampering)
- **Payment** — Razorpay integration (UPI, cards, netbanking, wallets) with idempotency guard; Cash on Delivery support
- **Offer Application** — Automatic discount percent (with cap) and free delivery (with threshold) applied server-side at order creation
- **Order Tracking** — Real-time status progression (Confirmed > Cooking > Ready > On the Way > Delivered); live rider location on map; ETA countdown; Google Maps navigation link to rider
- **Order History** — View last 3 orders by phone number with active-first sorting
- **Cancellation & Help** — Cancel order (only before preparing); send help message on cancelled orders; view refund status

### Admin/Owner Features
- **Order Lifecycle Dashboard** — Real-time order pipeline: confirm > accept (auto-calculates ETA from Google Maps) > mark preparing (prep deadline) > mark ready > manual dispatch
- **30-Second Grace Period** — Confirmed orders hidden for 30 seconds to prevent premature acceptance
- **Menu Management** — Add/edit/delete menu items, toggle availability, update prices, upload dish images to Supabase Storage (2MB limit, JPG/PNG/WebP/AVIF)
- **Rider Management** — Create/deactivate riders, reset passwords (bcrypt), view stats (total deliveries/earnings)
- **Offer Management** — Create discount_percent and free_delivery offers with time windows, overlap prevention, active/inactive toggling
- **Refund Processing** — Atomic refund lock (`paid` > `refund_processing` > `refunded`), Razorpay SDK payment fetch + refund, stuck-refund recovery tool
- **Revenue Analytics** — Daily total orders/revenue by status; 7-day chart with revenue, rider payouts, net margin; IST timezone calculations
- **Weekly Rider Payouts** — Auto-calculated earnings + nightly bonuses per rider; batch deduplication for dead miles; settlement with atomic RPC increment
- **Cancelled Orders View** — See cancelled orders with reasons, customer help messages, refund status
- **Online/Offline Toggle** — Restaurant availability toggle (blocks new orders when offline)
- **Prep Time Config** — Adjustable prep time (5-120 minutes) affecting ETA calculations

### Electron Desktop App (Owner)
- **New Order Bell** — Audio + visual popup for incoming orders (5-second auto-ring test on launch)
- **System Tray** — Minimized to tray with order count badge
- **Critical Notifications** — Native OS notifications for new orders
- **IPC Bridge** — Accept/dismiss orders directly from bell popup

### Rider Features
- **Authentication** — Phone + password login with bcrypt verification, JWT session (7-day expiry)
- **Order Broadcast** — View all unassigned orders (preparing/ready), accept with FCFS atomic lock
- **Active Order** — View accepted order details, customer address, delivery coordinates
- **Batch Delivery** — Accept up to 2 orders simultaneously; batch_id links them; dead miles deduplicated on second order
- **Manual Dispatch Gate** — Riders can only start riding after restaurant manually dispatches (status must be `out_for_delivery`)
- **Delivery Confirmation** — Mark delivery via atomic `deliver_order` RPC that updates order AND increments rider stats in one transaction
- **Live Location Tracking** — Dual-mode: Capacitor native foreground service (8s interval, 10m filter) or Web Geolocation watch (high accuracy, 10s timeout); rate-limited to 12 updates/minute
- **Earnings Dashboard** — Today's deliveries/earnings/distance, delivery fee vs pickup pay breakdown, nightly bonus progress bar (₹100 at 6, ₹200 at 10)
- **Weekly Earning Chart** — Mon-Sun breakdown with bonus per day, week totals
- **24h History** — Last 20 delivered orders in past 24 hours
- **Online/Offline Toggle** — Rider availability toggle
- **Settlement Status** — View settlement status for current week

---

## 5. KEY TECHNICAL ACHIEVEMENTS

### Real-Time Order Tracking
- **Server-side ETA calculation** using Google Maps Routes API (Directions V2) with `TWO_WHEELER` travel mode and `SHORTER_DISTANCE` reference route
- **Proximity override** — Coordinates within ~22 meters return 0.01km/60s (avoids unnecessary API calls)
- Real-time rider location polling on tracking page with automatic map centering
- **5 status stages** with animated progress bar and step descriptions

### Payment Integration (Razorpay)
- **DB-First Lock Pattern** — Order is created in DB BEFORE payment initialization, preventing orphaned transactions
- **Idempotency Guard** — Both `generateRazorpayOrder` and `verifyPaymentSignature` check existing state to prevent double-charges
- **Webhook Fallback** — Razorpay webhook (signature-verified via SDK) handles async `payment.captured`/`payment.failed` events independently of client callbacks
- **Atomic Refund Lock** — Status-based mutex prevents concurrent refunds: `paid` > `refund_processing` > `refunded` with rollback on Razorpay failure
- **Stuck Refund Recovery** — Admin tool that checks Razorpay API for actual refund state and reconciles stuck `refund_processing` orders

### Row Level Security (RLS)
- **orders**: Service role full access; customers read only own orders (phone from JWT)
- **offers**: Service role full access; anon reads active offers only
- **riders**: Service role read/update only (tightened from public MVP access)
- **rider_settlements**: Service role read/insert only
- All mutations use `supabaseAdmin` (service role) exclusively in Server Actions

### Delivery Pricing Engine
- **Tiered delivery fees**: ₹30 (up to 2km), ₹35 (up to 3km), ₹45 (up to 5km), ₹15 + ₹7/km beyond
- **Dead miles compensation**: ₹2/km paid by owner to rider (separate from customer delivery fee)
- **Batch delivery optimization**: Second order in batch has zero dead miles (deduplication)
- **Nightly bonus system**: ₹100 at 6 deliveries, ₹200 at 10 deliveries per night
- **Weekly settlement**: Auto-calculates total earnings + bonus, atomic RPC for `total_settled` increment

### Background Location Tracking (Android)
- **Native Capacitor plugin** (`LocationSyncPlugin.java`) runs as Android foreground service
- **Background GPS** continues when app is minimized/screen-off
- **HTTP sync endpoint** (`/api/rider/location`) with Bearer JWT auth, rate limiting, input validation
- **Web fallback** — Uses `navigator.geolocation.watchPosition` when Capacitor not available
- **Error resilience** — Consecutive errors tracked; falls back after 3 failures

### Security Measures
- **Content-Security-Policy**: Strict CSP (script-src, connect-src whitelisted) for main app; relaxed for rider WebView routes (Capacitor compatibility)
- **Strict-Transport-Security**: max-age=63072000 with includeSubDomains and preload
- **X-Content-Type-Options**: nosniff
- **Referrer-Policy**: strict-origin-when-cross-origin
- **X-Frame-Options**: DENY (main app)
- **Rate limiting**: In-memory sliding window per IP/phone/key (12 req/min for location, 10 for order creation, 5 for login, 30 for webhook)
- **Timing-safe password comparison**: SHA-256 hash + `timingSafeEqual` for admin login
- **Input sanitization**: XSS prevention via `<` > `&` HTML entity replacement on user-submitted strings
- **Server-side price validation**: All order totals recalculated from DB prices (prevents client-side tampering)
- **JWT signatures**: HS256 with jose library, HTTP-only cookies (admin/customer), bearer tokens (rider)
- **PII redaction**: Phone numbers masked as `****XXXX` in production logs (`redaction.ts`)
- **UUID validation**: All IDs validated as UUID v4 before DB queries

### Code Quality
- **TypeScript strict mode** — No `any` types (one explicit eslint disable for RPC call)
- **Consistent error handling** — Every async operation wrapped in try/catch
- **Structured logging** — All actions log entry/failure/success with identifiable prefixes
- **Atomic operations** — PL/pgSQL RPC functions for multi-table writes (`deliver_order`, `create_order_with_items`, `increment_rider_settlement`)
- **Revalidation** — `revalidatePath` used strategically after mutations for instant cache invalidation

---

## 6. DATABASE SCHEMA

### Core Tables (from `database.types.ts` + migrations)

| Table | Key Columns | Purpose |
|-------|------------|---------|
| **orders** | id, friendly_id, customer_name, customer_phone, items(JSONB), total_amount, payment_method, payment_status, order_status, lat/lng, delivery_coordinates(JSONB), distance_km, duration_seconds, eta_minutes, delivery_fee, discount_amount, applied_offers(JSONB), rider_id, rider_phone, rider_earning, rider_accepted_at, rider_started_at, delivered_at, razorpay_order_id, razorpay_payment_id, batch_id, manual_dispatch, prep_deadline, food_ready_at, latest_lat/lng, cancelled_by, cancel_reason, customer_help_message, refund_status, deleted_at, tracking_url | Central orders table |
| **order_items** | id, order_id, menu_item_id, price_at_order, quantity | Normalized line items |
| **menu_items** | id, name, price, category, category_id, image_url, is_available, is_veg, tags(JSONB) | Menu catalog |
| **categories** | id, name, display_order, is_active | Menu categories |
| **customers** | id, name, phone, address, total_orders | Customer records |
| **riders** | id, username, phone, password_hash, name, is_active, is_online, current_location(JSONB), total_deliveries, total_earnings, total_settled, status | Rider accounts |
| **rider_locations** | id, rider_id, lat, lng, location(JSONB), created_at | Location breadcrumb history |
| **rider_settlements** | id, rider_id, week_start, week_end, total_deliveries, total_earnings, total_bonus, total_amount, settled_at, notes | Weekly payout records |
| **offers** | id, type (discount_percent/free_delivery), label, config(JSONB), active, start_time, end_time | Promotional offers |
| **payments** | id, order_id, amount, method, razorpay_order_id, razorpay_payment_id, razorpay_signature, status | Payment records |
| **restaurant_settings** | id, online_status, prep_time_minutes, auto_reject_minutes | Global restaurant config |
| **restaurants** | id, name, address, phone, latitude, longitude, is_open | Restaurant info |
| **batches** | id, rider_phone, status, tracking_url | Legacy batch system |
| **delivery_assignments** | id, order_id, rider_id, status, assigned_at, picked_at, delivered_at | Delivery assignment log |
| **app_settings** | id, delivery_enabled, max_delivery_radius | App-level settings |
| **taxes** | id, name, percentage, is_active, restaurant_id | Tax configuration |
| **addon_groups / addon_items** | | Menu customization |
| **items / variations** | | Legacy schema artifacts |

### Database Functions (PL/pgSQL)
- `deliver_order(p_order_id, p_rider_id, p_rider_earning)` — Atomically updates order status AND increments rider stats
- `create_order_with_items(p_order JSONB, p_items JSONB)` — Atomic order + order_items insert in one transaction
- `increment_rider_settlement(p_rider_id, p_amount)` — Race-condition-free settlement counter increment
- `auto_reject_expired_orders()` — Auto-reject mechanism for unaccepted orders

### Indexes
- `idx_orders_order_status`, `idx_orders_customer_phone`, `idx_orders_razorpay_order_id`, `idx_orders_rider_id`, `idx_orders_deleted_at`
- `idx_riders_phone`, `idx_rider_locations_rider_id`
- `idx_offers_active`, `idx_offers_type`, `idx_offers_time_window`
- `idx_rider_settlements_rider_week` (unique), `idx_rider_settlements_rider_id`, `idx_rider_settlements_week_start`

---

## 7. APIs & INTEGRATIONS

### Razorpay Payment Gateway
- **SDK**: Server-side (`razorpay` npm package) for order creation, payment verification, refunds
- **Client-side**: `checkout.razorpay.com/v1/checkout.js` for payment modal
- **Webhook**: `/api/webhook/razorpay` — Handles `payment.captured` and `payment.failed` with signature verification via `Razorpay.validateWebhookSignature()`
- **Idempotency**: Both client callback and webhook check `payment_status` before updating

### Supabase
- **Database**: PostgreSQL with full type generation (`database.types.ts`)
- **Real-time**: Supabase real-time subscriptions for order status changes on tracking page
- **Storage**: `dish-images` bucket for menu item images with public URL generation

### Google Maps Platform
- **Routes API** (Directions V2): `routes.googleapis.com/directions/v2:computeRoutes` with TWO_WHEELER travel mode
- **Google Maps JavaScript API**: Embedded map on rider dashboard and customer tracking page

### Capacitor (Mobile)
- **App ID**: `com.go4bite.rider` (rider mobile app)
- **Server URL**: Points to Vercel deployment
- **Plugins**: Custom `LocationSync` native plugin for Android foreground GPS service

---

## 8. TESTING INFRASTRUCTURE

### Unit Tests (Vitest)
- **Framework**: Vitest 4.1.2 with jsdom environment, React plugin, globals enabled
- **Setup**: `src/tests/setup.ts` with mock configurations
- **Test locations**:
  - `src/tests/unit/lib/` — pricing, rateLimit, validation, distance, menuValidation
  - `src/tests/unit/actions/` — distanceActions
  - `src/tests/unit/hooks/` — useCart, useMenu
  - `src/tests/unit/components/` — OrderTracker, MenuItemCard, rider components (BonusProgress, DeliveryConfirmationModal, EarningsView, HistoryView, OrderBroadcast, TerminalView, WeeklyChart)
- **Component tests**: 14 test files in `src/components/**/**.test.tsx`
- **Dedicated commands**: `test:cod:unit` runs specific unit test files for the COD feature

### Integration Tests (Vitest, Node environment)
- **Config**: `vitest.integration.config.ts` (`environment: 'node'`, `fileParallelism: false`)
- **Test files**: `src/tests/integration/cod/`
- **Purpose**: Cash on Delivery flow integration tests

### E2E Tests (Playwright)
- **Config**: `playwright.config.ts` with Chromium, 60s timeout, 15s action timeout
- **Web server**: Spins up `next dev` at port 3000 with E2E env vars
- **Test files** (6 specs):
  - `cod-happy-path.spec.ts` — Full COD order flow
  - `cod-cancel-window.spec.ts` — Cancellation window testing
  - `discount-offer.spec.ts` — Discount offer application
  - `offer-scenarios.spec.ts` — Offer combinations
  - `route-audit.spec.ts` — Route/distance validation
  - `settlement-flow.spec.ts` — End-to-end settlement process
- **Dedicated commands**: `test:cod:e2e` runs specific Playwright specs

---

## 9. CODE QUALITY MEASURES

- **TypeScript strict mode**: `"strict": true` — no implicit any, strict null checks, strict function types
- **ESLint**: Next.js core-web-vitals + TypeScript rules
- **Build**: `next build` must pass before claiming completion
- **Test suite**: `npm run test` (Vitest) + Playwright E2E must pass
- **Verification protocol**: Build + test + lint required for all code changes
- **Anti-pattern enforcement**: No `any` types, server-side validation, try/catch on every async operation
- **Consistent return format**: All Server Actions return `{ success, data?, error? }`
- **Serverless rate limiting**: Documented limitation with Redis upgrade path noted in code

---

## 10. DEPLOYMENT

### Web Deployment
- **Platform**: Vercel (confirmed via `next.config.ts` allowed origins referencing `go4bite.vercel.app`)
- **Serverless**: Next.js 16 on Vercel Serverless Functions
- **Environment Variables**: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET, JWT_SECRET, GOOGLE_MAPS_API_KEY, NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, ADMIN_PASSWORD, NEXT_PUBLIC_RESTO_LAT, NEXT_PUBLIC_RESTO_LNG

### Desktop Deployment
- **Electron**: Windows NSIS installer (`electron-builder --win`)
- **App ID**: `com.go4bite.dashboard`
- **One-click install**: Disabled (allows custom directory)
- **Assets**: Icons via `scripts/generate-icons.js`

### Mobile Deployment
- **Capacitor**: Android APK build
- **Tunnel**: Cloudflare tunnel script (`scripts/start-tunnel.mjs`) for local dev testing on mobile

### CI/CD Hints
- Playwright config has `CI` environment detection for retries (2 on CI, 0 locally)
- `forbidOnly: !!process.env.CI` prevents `.only` tests in CI
- Pre-deploy checklist: `python .opencode/scripts/checklist.py`

---

This project demonstrates a production-grade, multi-persona restaurant delivery platform with real-world payment integration, live GPS tracking, atomic database operations, comprehensive security, desktop + mobile app support, and a thorough testing pyramid.
