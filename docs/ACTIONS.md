# Server Actions

Server Actions live in [src/app/actions](../src/app/actions) and are callable from client components. Treat every action as a public endpoint: authorize, validate, recompute money server-side, and return a result object instead of leaking a stack trace. The UI calls these from checkout ([CheckoutForm.tsx](../src/components/CheckoutForm.tsx)), the admin shell ([admin/layout.tsx](../src/app/admin/layout.tsx)), and the rider dashboard ([rider/dashboard/page.tsx](../src/app/rider/dashboard/page.tsx)).

## Contract and conventions

The standard shape is `{ success: boolean; data?: T; error?: string }`. Success responses may omit `data`; failures must include `error`. Actions catch expected failures and return the object rather than throwing, so callers must check `success`.

| Return shape | Actions | Note |
|---|---|---|
| `{ success, data?, error? }` | Most reads and mutations | Standard contract |
| `{ success, data?, error?, warning? }` | `cancelOrder`, `updateOrderStatus` | `warning` means the primary action succeeded but refund/return follow-up needs attention |
| `{ success, message? }` | `verifyPaymentSignature` | Idempotent "already processed" responses use `message`, not `data` |
| Flat `{ success, razorpayOrderId, amount, currency, keyId }` | `generateRazorpayOrder` in [orderActions.ts](../src/app/actions/orderActions.ts) | Payment-modal payload, not `data` |
| `{ success, data?, error?, code?, riderName? }` | `dispatchOrder` | `RIDER_OFFLINE` is a domain refusal |
| `{ success, dispatchedVia }` / `{ success, code: 'RIDER_SETTLES' }` | `dispatchOrder`, `markDeliveredByOwner` | Extra routing fields |
| `{ success, categories, items, error? }` | `getMenuData` in [menuActions.ts](../src/app/actions/menuActions.ts) | Domain-shaped read |
| `{ success, order }` or `{ success: false, reason }` | `getOrderById` in [trackActions.ts](../src/app/actions/trackActions.ts) | `reason` is `not_found` or `server_error` |
| `OrderSummary[]`, `{ locked: boolean }` | `getOrdersByPhone`, `getPublicLicenseState` | Unauthorized reads deliberately return empty/null/fail-open, never PII |
| `{ success, data?: ProvisionResult, error? }` | `provisionRestaurant`, `extractMenuDraft` | Setup-token guarded, not session guarded |

A successful refund request is not a completed refund: `executeRefund` may leave the order in `refund_processing` until the provider confirms. Read the returned status and the DB row, not just `success`.

## Auth, validation, and rate limiting

| Caller | Check | Mechanism |
|---|---|---|
| Admin | `verifyAdminSession` from [auth.ts](../src/lib/auth.ts) | `__Host-admin_session` (fallback `admin_session`) JWT, 24h, role key + issuer/audience + server-side `token_version` epoch from `admin_session_state` |
| Rider | `verifyRiderToken` / `verifyRiderSession` | Explicit `sessionToken` argument for most rider actions; 7d JWT; every verify re-reads `riders.token_version` and `is_active` |
| Customer | `verifyCustomerSession` | `customer_session` JWT, 7d; signed `orderIds` are the capability; `phone_verified` is only trusted when true |
| Setup/onboarding | `verifySetupToken` + `setupEnvAllowed` | Short-lived setup capability, not a user session |
| Anonymous | Per-action `rateLimit` | Public menu/offer/config/license reads and route lookups |

- Roles use separate signing keys and issuer/audience pairs from [jwtSecrets.ts](../src/lib/jwtSecrets.ts); `/admin/*` pages are additionally guarded by [proxy.ts](../src/proxy.ts). Every admin-domain action still calls `verifyAdminSession` itself.
- Admin login and password rotation are in [authActions.ts](../src/app/actions/authActions.ts). Logout bumps the global admin epoch, invalidating outstanding cookies. Login is refused when the license is `locked`; grace still permits renewal.
- Rider delivery mutations bind the token subject to the supplied `riderId` (`session.session.id !== riderId` is rejected). A deactivated rider or bumped `token_version` fails immediately.
- Customer order access uses `customerSessionAllowsOrder` from [customerSession.ts](../src/lib/customerSession.ts): the order ID must be in the signed session, and a verified phone must match. Guest sessions have an empty phone and are scoped to the order IDs they created.
- Input validation helpers in [validation.ts](../src/lib/validation.ts): UUID, 10-digit phone, address length, integer quantity (1-20), latitude/longitude, and operating hours. Order actions additionally enforce menu availability, delivery radius, offer validity, and license state.
- Pricing is recomputed from menu rows in `quoteOrder` and `createOrder`; the client's `total_amount` is not trusted. COD is additionally gated by `NEXT_PUBLIC_ENABLE_COD`.
- Rate limiting is the in-process Map in [rateLimit.ts](../src/lib/rateLimit.ts): one-minute window, per-instance only (no shared Redis). Examples: login/change-password 5 per IP, create-order 10 per phone and 10 per IP, quote 10 per IP, delivery-fee preview 30 per IP and 60 per instance (plus the internal Routes caps in [distanceRoutes.ts](../src/lib/distanceRoutes.ts)), menu AI 10 per IP, ratings 20 per IP, pickup-code reads 20 per rider+order, return OTP 10 per order and 10 per rider.

## Actions by domain

| Domain | File | Representative actions | Auth |
|---|---|---|---|
| Admin session | [authActions.ts](../src/app/actions/authActions.ts) | `login`, `logout`, `changePassword` | Public login; admin for the rest |
| Owner order operations | [ownerActions.ts](../src/app/actions/ownerActions.ts) | `acceptOrder`, `markFoodReady`, `dispatchOrder`, `markDeliveredByOwner`, `ownerConfirmDelivery`, `initiateRefund`, `combineAndDispatch`, `confirmFoodReturn`, `forceCloseReturn` | Admin |
| Admin order/catalog | [adminActions.ts](../src/app/actions/adminActions.ts) | `updateOrderStatus`, `updatePaymentStatus`, `deleteOrder`, menu/category CRUD, `uploadDishImage`, `getAdminOrderById` | Admin |
| Customer ordering | [orderActions.ts](../src/app/actions/orderActions.ts) | `quoteOrder`, `createOrder`, `generateRazorpayOrder`, `verifyPaymentSignature`, `cancelOrder`, `sendHelpMessage`, `updateRefundStatus` | Public create/quote; customer session for order mutations; admin for `updateRefundStatus` |
| Menu reads / import | [menuActions.ts](../src/app/actions/menuActions.ts), [menuImportActions.ts](../src/app/actions/menuImportActions.ts) | `getMenuData`, `extractMenuDraft` | Public read; setup token for import |
| Offers | [offerActions.ts](../src/app/actions/offerActions.ts) | `getActiveOffers`, `getAllOffers`, `createOffer`, `updateOffer`, `toggleOffer`, `deleteOffer` | Public active read; admin writes |
| Rider delivery | [riderActions.server.ts](../src/app/actions/riderActions.server.ts) (re-exported by [riderActions.ts](../src/app/actions/riderActions.ts)) | `loginRider`, `getRiderSession`, `acceptOrder`, `startRiding`, `verifyRiderPickupCode`, `markOrderAsDeliveredRider`, `updateLocation` | Rider token; admin fallback on a few reads |
| Rider management | [riderManagementActions.ts](../src/app/actions/riderManagementActions.ts) | `getAllRiders`, `createRider`, `toggleRiderStatus`, `resetRiderPassword` | Admin |
| Customer tracking | [trackActions.ts](../src/app/actions/trackActions.ts) | `getOrderById`, `getOrdersByPhone`, `getRecentOrdersForSession`, `getOrderTrackingData`, `getCancelPreview`, `getRiderLocationForOrder` | Customer session; `getServerNow` public |
| Ratings | [ratingActions.ts](../src/app/actions/ratingActions.ts) | `submitDishRatings`, `getOrderRatings`, `getDishRatingSummary`, `getDishRatingBreakdown` | Customer for submit/own read; admin breakdown |
| Settlements | [settlementActions.ts](../src/app/actions/settlementActions.ts) | `settleWeeklyPayout`, `getSettlementHistory`, `getRiderWeekSettlementStatus` | Admin; rider for own week status |
| Settings / profile / payment config | [settingsActions.ts](../src/app/actions/settingsActions.ts), [restaurantProfileActions.ts](../src/app/actions/restaurantProfileActions.ts), [paymentSettingsActions.ts](../src/app/actions/paymentSettingsActions.ts) | `getAppSettings`, `updateAppSettings`, `saveRestaurantProfile`, `getPublicCheckoutConfig`, `savePaymentSettings` | Mixed: rate-limited public reads, admin writes |
| License / usage / onboarding | [licenseActions.ts](../src/app/actions/licenseActions.ts), [usageActions.ts](../src/app/actions/usageActions.ts), [onboardingActions.ts](../src/app/actions/onboardingActions.ts) | `getPublicLicenseState`, `getMonthlyUsage`, `provisionRestaurant` | Public, admin, setup token respectively |
| Routes / distance | [distanceActions.ts](../src/app/actions/distanceActions.ts) | `quoteDeliveryFee` | Public, rate-limited (30/min per IP + 60/min per instance) fee preview. Raw Routes proxies (`getGoogleMapsRouteData`, `getGoogleMapsRouteDataForAddress`, `getGoogleMapsTripRouteData`, `getGoogleMapsRouteMatrixData`) and `fetchRoutePolyline` are internal in [distanceRoutes.ts](../src/lib/distanceRoutes.ts) / [routePolyline.ts](../src/lib/routePolyline.ts) — no `'use server'`, so no public action IDs. Rate caps are per process; set a Google Cloud Compute Routes quota as the hard billing backstop |
| Printing | [printActions.ts](../src/app/actions/printActions.ts) | `getOrderForPrint` | Admin |
| Push subscriptions | [pushSubscriptionActions.ts](../src/app/actions/pushSubscriptionActions.ts) | `savePushSubscription`, `deletePushSubscription` | Rider session |
| Return OTP | [returnOtpActions.ts](../src/app/actions/returnOtpActions.ts) | `getOrderReturnOtp`, `verifyReturnHandbackOtp` | Admin display; rider verification |
| Reports | [reportActions.ts](../src/app/actions/reportActions.ts) | `getDailyReport` | Admin |

## Order state machine

Statuses are defined in [payment.ts](../src/types/payment.ts): `created`, `confirmed`, `preparing`, `ready`, `awaiting_pickup_otp`, `out_for_delivery`, `delivered`, `cancelled`. The admin allow-list and transition map are in [adminActions.ts](../src/app/actions/adminActions.ts).

| From | To | Action(s) | Guards |
|---|---|---|---|
| `created` | `confirmed` | `verifyPaymentSignature`, Razorpay `payment.captured` webhook, `updateOrderStatus` | Online payment must be provider-verified; admin force-confirm requires `payment_status = paid` |
| `created` | `cancelled` | `cancelOrder`, `updateOrderStatus` | Customer session must own the order |
| `confirmed` | `preparing` | `acceptOrder`, `updateOrderStatus` | `acceptOrder` requires known distance; mints pickup code and prep deadline |
| `confirmed` | `cancelled` | `cancelOrder`, `updateOrderStatus` | Cancellation stage computed from age/rider/status |
| `preparing` | `ready` | `markFoodReady`, `updateOrderStatus` | Prep status only; stamps `food_ready_at` |
| `preparing` | `cancelled` | `cancelOrder`, `updateOrderStatus` | Pickup code closed |
| `ready` | `out_for_delivery` | `verifyRiderPickupCode`, `dispatchOrder`, `updateOrderStatus` | Dispatch is `verifyRiderPickupCode` or the manual `dispatchOrder`. Batched sibling must also be `ready` and rider online. Admin override stamps delivery proof |
| `ready` | `cancelled` | `cancelOrder`, `updateOrderStatus` | Pickup code closed |
| `awaiting_pickup_otp` | `out_for_delivery` / `cancelled` | `updateOrderStatus` only | Accepted by the admin transition map; no current server action sets this status (reserved/legacy) |
| `out_for_delivery` | `delivered` | `markOrderAsDeliveredRider`, `markDeliveredByOwner`, `ownerConfirmDelivery`, `updateOrderStatus`, `auto_complete_stuck_orders` | Rider path requires ownership, pickup proof, GPS proximity, batch stop order; owner path is riderless-only or an audited override; cron only closes riderless orders older than two hours |
| `out_for_delivery` | `cancelled` | `cancelOrder`, `updateOrderStatus` | Stage 3 with a rider: creates `order_returns`, issues return OTP, queues refund |
| `delivered` / `cancelled` | - | - | Terminal |

Additional guards:
- Every write is status-guarded (`.eq('order_status', current)`) so concurrent transitions fail with a refresh message instead of overwriting.
- `acceptOrder` refuses an order whose delivery distance cannot be resolved.
- Rider delivery via `deliver_order` RPC settles earnings exactly once; `markDeliveredByOwner` refuses rider-assigned orders (`RIDER_SETTLES`).
- Stage 3 returns block the rider from new offers until the owner confirms the handback or force-closes it.

## Payment and refund lifecycle

Payment statuses are `pending`, `paid`, `failed`, `requires_refund`, `refund_processing`, `refunded`.

- Online order: `createOrder` writes `created` + `pending`; `generateRazorpayOrder` reuses an existing provider order ID; `verifyPaymentSignature` validates the Razorpay signature, then fetches the provider payment and verifies captured status plus the exact paise amount in [paymentVerify.ts](../src/lib/paymentVerify.ts). Only then does it write `paid` + `confirmed`.
- Webhook path: [api/webhook/razorpay/route.ts](../src/app/api/webhook/razorpay/route.ts) verifies the signature, requires `x-razorpay-event-id`, claims it through the webhook ledger, then runs [webhookHandlers.ts](../src/lib/webhookHandlers.ts). Captured/failed/refund events are idempotent and status-guarded. Amount mismatches flag `requires_refund` instead of marking paid.
- COD order: `createOrder` writes `confirmed` + `pending`; delivery via the rider/owner path settles it to `paid`. Admin `updatePaymentStatus` cannot mark an online order paid; that path is reserved for the verified provider flow.
- Payment failure moves a non-cancelled order back to `created` + `failed`; a paid/refund-flagged order ignores stale failure events.
- Cancellation computes the refund in [cancellation.ts](../src/lib/cancellation.ts), writes `cancellation_refund_amount`, and moves captured money to `requires_refund` before attempting the provider call.
- Refund execution is centralized in [refundExecution.ts](../src/lib/refundExecution.ts). It atomically claims `paid`/`requires_refund` as `refund_processing`, then refunds the resolved amount. Only a provider `processed` receipt, or a re-fetch proving the money landed, closes the row as `refunded`; otherwise it remains retryable.
- Refund precedence: explicit admin override, then `cancellation_refund_amount`, then the full captured residual; always clamped to `payment.amount - amount_refunded`.
- Recovery: admin `recoverStuckRefunds` / `runRefundRecovery`, plus the secret-guarded [recover-refunds cron](../src/app/api/cron/recover-refunds/route.ts). The payment reconciliation cron repairs provider/DB divergences. Refund webhooks reconcile against provider lifetime `amount_refunded`; partial refunds on a flagged order keep `requires_refund`.
- Boundary: no client-supplied amount, payment status, or signature can mark money as settled. `executeRefund` itself is session-free; callers must authorize first (`initiateRefund` is admin-only, `cancelOrder` requires a customer session).

## OTP and idempotency boundaries

Pickup code:
- `acceptOrder` calls `mintPickupCode` in [pickupCode.ts](../src/lib/pickupCode.ts): a six-digit code, HMAC-hashed with the order ID, plus an AES-GCM encrypted copy for the owner panel. Active codes are unique per restaurant.
- The owner panel displays the code; the rider app only accepts it. `verifyRiderPickupCode` compares the submitted code to the hash and calls the `verify_pickup_code` RPC, which sets `out_for_delivery`, stamps `pickup_otp_verified_at`, sets `manual_dispatch = false`, and closes the code in one transaction.
- Wrong codes increment `order_pickup_codes.attempts`; after `PICKUP_CODE_MAX_ATTEMPTS` the row locks for `PICKUP_CODE_LOCKOUT_SECONDS`.
- `dispatchOrder` remains the audited manual fallback (`manual_dispatch = true`) for a rider who cannot enter the code. Cancellation closes the code via `closePickupCode`; the dispatch RPC closes it itself.
- Delivery actions refuse rows without `pickup_otp_verified_at`; `ownerConfirmDelivery` also refuses without it.
- The admin forced transition still stamps the same proof with an audit note.

Return OTP:
- Stage-3 cancellation inserts `order_returns` and calls `ensureReturnOtp` in [otpIssuer.ts](../src/lib/otpIssuer.ts). The owner displays it with `getOrderReturnOtp`; the assigned rider verifies with `verifyReturnHandbackOtp`.
- Codes are hashed/encrypted like pickup codes and expire per `PICKUP_OTP_TTL_SECONDS` (default 180s). Wrong attempts increment `attempts`; the action locks for five minutes after the third wrong attempt.
- Verification only stamps `handed_back_at`. `confirmFoodReturn` resolves the return as `returned`; `forceCloseReturn` resolves it as `force_closed` after the configured SLA, with optional penalty.
- An already-resolved return returns success for retry safety.

Idempotency boundaries:

| Operation | Key / guard | Repeat behavior |
|---|---|---|
| `createOrder` | Client `idempotency_key` checked in DB | Returns the existing order |
| `generateRazorpayOrder` | Stored `razorpay_order_id` (+ race re-read) | Returns the existing provider order |
| `verifyPaymentSignature` | `payment_status = paid` | Returns success with "Already processed" |
| `cancelOrder` | Already `cancelled` | Returns success |
| Rider delivery | `deliver_order` RPC status/proof guards | Repeat after success returns success |
| Dispatch | `dispatch_pickup_order` updates only `ready` rows | Action rejects a non-ready order |
| Refund | Atomic `paid`/`requires_refund` to `refund_processing` claim | Concurrent callers get one winner |
| Webhook | `x-razorpay-event-id` ledger claim | Duplicate events are acknowledged without reprocessing |
