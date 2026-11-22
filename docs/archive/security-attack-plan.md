# OPERATION: BREAK-GO4BITE — Level-wise Attack Plan (plan only) — HISTORICAL

> **Pre-SaaS threat model.** Multi-tenant P1 has since landed: tenant-table access
> goes through `src/lib/tenantDb.ts`, and the static gate enforces R1-R3/R9. Treat
> the "single-tenant" notes below as historical; see `AGENTS.md` for current rules.

Read-only threat model produced from a full recon of the repo (all 23 server actions, RLS migrations, Razorpay webhook, OTP, settlements). Companion to the findings checklist in `todo.md` — the attack steps below explain *how* to exploit each finding; `todo.md` tracks the fixes.

**Rules of engagement:** run on `localhost` + a throwaway Supabase project + Razorpay **test** keys. Never probe a live deployment.

---

## LEVEL 1 — Secret Archaeology (lowest skill, highest payoff)

**Goal: get `JWT_SECRET` / `service_role` key → total compromise without touching the app.**

| # | Attack | How | Expected result | Fix |
|---|--------|-----|-----------------|-----|
| 1.1 | Git history dump | `git log -p -- .env` / `git rev-list --all \| xargs git grep SUPABASE_SECRET_KEY` | Old commits + `.env` in history leak `JWT_SECRET`, `SUPABASE_SECRET_KEY`, `CRON_SECRET`, `CENTRAL_SUPABASE_SERVICE_ROLE_KEY` → forge `admin_session` cookie, bypass all RLS | Rotate **all** keys now; `git filter-repo`; add `.env` history scan to CI |
| 1.2 | Electron installer extraction | Install `release/*.nsis.exe` → read `resources/.env` | Historical builds bundled plaintext service keys (see `docs/security-audit-2026-10-09.md:22-24`) | Verify `outputFileTracingExcludes` actually excludes; rebuild installer; revoke old keys |
| 1.3 | Client bundle audit | `npm run build` → grep `.next/static` for `secret\|key\|token` | Confirms no `NEXT_PUBLIC_` secret leak (env-audit test exists — verify it runs in CI) | Keep `env-audit.test.ts` as merge gate |
| 1.4 | Onboarding JSON on disk | Compromise (or inspect) server disk: `onboarding/<slug>.json` | Contains plaintext `supabaseSecretKey` + `adminPassword` (`onboardingActions.ts:130-135`) | Stop writing secrets to disk; read from env/central DB |
| 1.5 | Error oracle | `login` with missing env vs bad password (`authActions.ts:72-96`) | "Server configuration error" vs "Invalid password" fingerprints server config | Return one generic error |

---

## LEVEL 2 — Identity & Session Attacks

**Goal: become admin/rider/customer without credentials.**

| # | Attack | How | Fix |
|---|--------|-----|-----|
| 2.1 | **Stolen admin cookie survives password reset** — no `token_version` for admin | Steal `admin_session` cookie → owner runs `changePassword` → replay cookie to `/admin/orders`. Valid 24h (`authActions.ts:98-110`, `auth.ts:26-42`) | Add admin `token_version` epoch in `owner_credentials`, check in `verifyAdminSession`, bump on changePassword/logout |
| 2.2 | **JWT forgery** (needs 1.1 leak) | `SignJWT({role:'admin'}).sign(JWT_SECRET)` → one secret signs admin+rider+customer (`auth.ts:5-13`) | Per-role secrets or HKDF-derived; add `iss`/`aud` |
| 2.3 | **Role confusion** | `verifyCustomerSession` (`auth.ts:134-148`) doesn't check `role` claim — rider token presented as customer session verifies signature | Check `role` in every verify fn + pin `jwtVerify(..., {algorithms:['HS256']})` (`auth.ts:35,69,115,143`) |
| 2.4 | **Pickup OTP attacks** | a) DB leak = plaintext OTPs (`order_pickup_otps.otp_code`, `riderActions.server.ts:614-621`); b) `verifyPickupOtp` has no `rateLimit` → fan out across 1000 orders in parallel; c) re-tap "Arrived" to regenerate OTP and invalidate real handover (`:565` no throttle) | Hash OTPs at rest; `rateLimit` on verify; cooldown on regeneration |
| 2.5 | **Customer impersonation via order creation** | `createOrder` accepts any 10-digit phone, no OTP proof (`orderActions.ts:426-441`) → attacker gets `customer_session` bound to victim's phone | OTP-verify phone before session issuance |
| 2.6 | **Cookie hardening** | `secure` flag depends on `NODE_ENV` (`authActions.ts:113-119`); no `__Host-` prefix → subdomain shadowing on shared hosting | Always `secure:true`, `__Host-` prefix, `sameSite:'strict'` for admin |
| 2.7 | **bcrypt DoS** | `changePassword` accepts 1MB password → bcrypt burn (`authActions.ts:133-162`); >72B silent truncation | Max 72-byte check + strength policy |
| 2.8 | **Setup takeover/SSRF** (non-prod gated) | `provisionRestaurant` accepts arbitrary `supabaseUrl` → SSRF to `https://` metadata hosts; default `SETUP_TOKEN` in `.env` (`onboardingActions.ts:47-52`, `setupGate.ts`) | Allow-list `*.supabase.co`; hash-compare token; never accept secret key as input |

---

## LEVEL 3 — Payment & Money-Flow Attacks

**Goal: eat free, steal refunds, break the money invariants.**

| # | Attack | How | Fix |
|---|--------|-----|-----|
| 3.1 | **COD bypass (HIGH — client-only gate)** | Set `NEXT_PUBLIC_ENABLE_COD=false`, then call server action directly: `createOrder({payment_method:'cod'})` via devtools → order `confirmed`, unpaid, kitchen cooks (`orderActions.ts:376`, gate only in `CheckoutForm.tsx:28`) | Server-side check: reject `cod` when `NEXT_PUBLIC_ENABLE_COD!=='true'` |
| 3.2 | **Unauthenticated verify oracle** | `verifyPaymentSignature` (`orderActions.ts:623-793`) has no session + no rate limit → unlimited probing/enumeration of other orders' payment state | Add `verifyCustomerSession` ownership + `rateLimit` |
| 3.3 | **Zero-rupee COD order** | Admin creates `discount_percent:100` offer (allowed, `offers.ts:27-77`) + `free_delivery threshold:0` → `total_amount=0` passes `CHECK(>=0)` (`order_total_guard.sql:36`) → free confirmed COD orders | Guard `finalTotal > 0` for COD in RPC + block 100% offers |
| 3.4 | **Webhook replay/flood** | No `x-razorpay-event-id` ledger (`webhook/route.ts:9-45`); state-machine guards prevent double-credit (done right) — verify with concurrent duplicate events; flood endpoint to starve the 30/min bucket | Store event IDs, dedupe; alert on flood |
| 3.5 | **1-paise float drift DoS** | Item prices summing to ₹X.005 → `round2` vs Razorpay paise mismatch → legit payment flagged `requires_refund` (`paymentVerify.ts:44`, `billMath.ts:19`) → customer paid, order stuck | Integer paise end-to-end; tolerate ±1 paise or use banker's rounding |
| 3.6 | **Cron silence = refund black hole** | Unset `CRON_SECRET` → all 3 crons 401 forever, no alarm → `requires_refund` orders never recover (`cronAuth.ts:3-9`) | Startup assertion + alerting when crons stop succeeding |
| 3.7 | **Refund race audit** | Double-refund blocked by atomic `refund_processing` claim (`ownerActions.ts:1322-1328`) — but confirm `recoverStuckRefunds` + concurrent owner click can't interleave on a second serverless instance | Write a concurrent integration test (two parallel `initiateRefund` calls) |

---

## LEVEL 4 — Authorization, IDOR & PII

**Goal: read every customer's phone/address and rider GPS.**

| # | Attack | How | Fix |
|---|--------|-----|-----|
| 4.1 | **Tracking bearer-capability leak (HIGH)** | Any holder of an order UUID gets full PII: `customer_name, customer_phone, delivery_address, lat/lng, rider_phone` + live rider GPS — `getOrderById` (`trackActions.ts:110-131`), `getOrderTrackingData` (`:203-259`), `getRiderLocationForOrder` (`:150-183`) — no auth, no HMAC. UUID leaks via Referer/logs/WhatsApp shares | Sign tracking URLs (HMAC + expiry); drop `customer_phone` from anon projection |
| 4.2 | **Rate-limit evasion via XFF** | `trackActions.clientKey()` trusts `x-forwarded-for` leftmost entry (`trackActions.ts:18-29`) → rotate header = fresh buckets = unlimited tracking scrape | Use `getClientIp()` everywhere |
| 4.3 | **Rider PII over-collection** | `getOffersForRider` does `select('*')` on all unassigned orders (`riderActions.server.ts:1115-1145`) → rogue rider harvests every pending customer's phone/address | Project only offer-card fields; fetch PII post-accept |
| 4.4 | **Push token hijack/DoS** | `deletePushSubscription` lacks `eq('rider_id', session.id)` (`pushSubscriptionActions.ts:58-61`); upsert `onConflict:'token'` lets a rider overwrite another's token | Scope both ops to `session.rider.id` |
| 4.5 | **RLS regression probe** | With anon key: `GET /rest/v1/rider_locations?select=*`, `orders`, `orders_broadcast`, `riders_tracking`, `order_pickup_otps` → all must 401/0-rows; run live `rpc execute` probes for `deliver_order`, `increment_rider_settlement`, `join_batch` as anon | Automated CI probe against staging DB (post-migration smoke) |
| 4.6 | **Multi-tenant latent IDOR** | Admin actions never scope `restaurant_id` (`adminActions.ts` everywhere) — this was safe single-tenant, but P1 landed `tenantDb` for the converted slice; remaining unscoped admin actions are P2+ conversion debt | Convert each admin query to `tenantDb(tenantId)`; add each file to `DEBT_ALLOWLIST` only with a REPORT §9 phase label |

---

## LEVEL 5 — Business-Logic Fraud Chains

**Goal: monetize — fee evasion, payout fraud, reputation manipulation.**

| # | Attack chain | Steps | Fix |
|---|--------------|-------|-----|
| 5.1 | **Delivery-fee evasion** | Spoof `lat/lng` to within `~21m` of resto coords (`distanceActions.ts:111` proximity override) → distance 0.01 km → ₹30 slab, real address 15 km away. No geocode-vs-address verification anywhere (`orderActions.ts:201-214`) | Verify pin vs geocoded address; flag >200m mismatch; keep fee on real address |
| 5.2 | **Rider payout farm (CRITICAL chain)** | Burner customer COD orders (cheap, fee-minimized via 5.1) → accomplice rider `accept → startRiding → markOrderAsDeliveredRider` — `deliver_order` RPC (`20260509:22-28`) checks only `rider_id`+status, **no GPS/arrival proof** → earnings + `BONUS_6/10` accumulate → admin settles week (`settlementActions`) | Velocity/arrival check before `deliver_order`; require OTP always; anomaly detection on delivery cadence |
| 5.3 | **Rider GPS spoofing** | `record_rider_location` accepts any valid-range coords (`riderLocationWrite.ts:29-90`) → phantom ETA, fake proximity for dispatch | Velocity cap (reject >120 km/h deltas), map-match, distance-from-route sanity |
| 5.4 | **Kitchen DoS via order flood** | Rotate burner phones: 10/min **per phone**, no IP/global cap on `createOrder` (`orderActions.ts:338`) → hundreds of `confirmed` orders live 5-45 min before auto-cancel → staff overwhelmed | Composite IP+phone limit; per-IP global order cap; captcha at threshold |
| 5.5 | **Google Maps bill burn** | `quoteOrder` unthrottled (`orderActions.ts:260`) + anonymous `distanceActions` endpoints → indirect billed `computeRoutes` calls; global caps are in-memory (see L6) | Throttle `quoteOrder`; per-account quotas |
| 5.6 | **Rating/reputation fraud** | 3 burner COD orders → 3 five-star ratings per dish (threshold default 3) → inflated scores; admin insider can drop threshold to 1 (`settingsActions.ts:50`) | Tie rating to non-refunded delivered orders; minimum spend; anomaly flags |
| 5.7 | **License/SaaS evasion (platform loss)** | Block egress to license URL → `fail_open` keeps orders flowing (`license.ts:99-113`); deploy without license env → `unconfigured` = free forever (`orderActions.ts:329-337`) | Shorter fail-open TTL; alert on persistent fail_open; hard block after N hours |
| 5.8 | **OTP rotation DoS on handover** | Rider re-triggers `markArrivedAtRestaurant` → regenerates OTP, invalidates real one (`riderActions.server.ts:565-621`, no cooldown) | Cooldown or single-issue per order stage |

---

## LEVEL 6 — Availability, Cost & Infra Burn

| # | Attack | How | Fix |
|---|--------|-----|-----|
| 6.1 | **Systemic: in-memory rate limiter** | `rateLimit.ts:2` per-instance `Map` on serverless → every limit in the app is N× bypassable by fanning requests across instances/cold starts. Amplifies L2-L5 attacks | Move to Upstash/Redis or Supabase table-based limiter; root amplifier — fix first |
| 6.2 | **Global bucket DoS** | Off-Vercel, all clients share `untrusted` bucket (`clientIp.ts:20`) → 1 attacker exhausts 30/min webhook bucket → real Razorpay retries get 429 → payments stall | Require `TRUST_PROXY=1` config at startup; alert on shared-bucket saturation |
| 6.3 | **DB bloat** | Unbounded `reason`/`message` strings (`cancelOrder:855`, `sendHelpMessage:950`), 10MB dish images × unlimited uploads, huge LLM-inserted menu names (`normalizeGeminiItems` no caps) | Length caps server-side; per-admin upload quota |
| 6.4 | **Upload abuse** | MIME from `file.type` (client-controlled), extension from filename not allowlisted → SVG/HTML polyglot into public bucket (`adminActions.ts:827-839`) | Magic-byte sniff; extension allowlist; storage bucket `allowed_mime_types`; re-encode via sharp |
| 6.5 | **image_url scheme abuse** | `javascript:` / attacker-host URL stored via `addMenuItem` (`adminActions.ts:439-441`, only length-checked) | Allow-list `https://*.supabase.co` for `image_url` |
| 6.6 | **E2E bypass on previews** | `E2E_MODE+E2E_ALLOWED` opens admin pages on misconfigured preview (`proxy.ts:27-34`) — page shell only, DB still gated | Bind to `NODE_ENV==='production'` hard-off + remove from shipped image |
| 6.7 | **Prompt injection → menu poisoning** | Adversarial text printed on a menu photo → Gemini returns attacker-crafted items/prices → owner clicks Import → poisoned menu (`menuAi.ts`, `onboardingActions.ts:89-108`) | Length caps, price sanity range, human diff review enforced |

---

## Fix Priority (dependency order — do top-down)

1. **Rotate + purge secrets** (L1) — everything else is moot while `JWT_SECRET`/service keys are in git/Electron history.
2. **Redis/Upstash rate limiter** (L6.1) — kills the amplifier behind 8 other findings.
3. **Server-side COD gate** (L3.1) — direct revenue loss, 1-line fix.
4. **Signed tracking URLs + field projection** (L4.1, L4.3) — PII leak.
5. **Admin `token_version` + role/alg pinning** (L2.1-L2.3).
6. **`deliver_order` arrival proof + GPS velocity check** (L5.2, L5.3) — payout fraud.
7. **Auth+rateLimit on `verifyPaymentSignature`**, zero-rupee guard, paise-safe rounding (L3).
8. **Upload hardening + input caps** (L6.3-L6.5).
9. **Push token scoping, quoteOrder throttle, license fail-open alerting** (L4.4, L5.5, L5.7).

Add a `tests/unit/security/` attack-test per level (extend existing `env-audit`, `secdefPinLint`, `searchPathPins` gates).
