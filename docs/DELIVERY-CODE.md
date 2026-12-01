# Delivery Handover Proof (Customer-Held 6-Digit Code)

Proof that an order reached the customer at the doorstep (`Phase 1 / Backlog Item 4`).

## End-to-End Flow

1. **Order creation (`src/app/actions/orderActions.ts`):** `createOrder` generates `orderId = randomUUID()` upfront and calls `buildDeliveryCode(orderId)` in `src/lib/deliveryCode.ts`, binding the 6-digit ASCII code to the order via `delivery-code:v1:{orderId}:{code}` before invoking `create_order_with_items`. All app-created orders persist `delivery_code_required = true`, an HMAC-SHA256 digest (`delivery_code_hash`), and an AES-256-GCM sealed copy (`delivery_code_encrypted`, purpose `'delivery-code'` via `src/lib/sealedSecret.ts`).
2. **Pre-dispatch secrecy & query allowlisting (`src/app/actions/trackActions.ts`, `src/app/actions/riderActions.server.ts`, DB grants):**
   - `REVOKE SELECT (delivery_code_hash, delivery_code_encrypted) ON public.orders FROM anon, authenticated`.
   - `fetchActiveOrders` and `getRiderActiveOrder` use an explicit column allowlist (`RIDER_ACTIVE_ORDER_COLUMNS`) + `sanitizeRiderActiveOrder` so neither `delivery_code_hash` nor `delivery_code_encrypted` ever reaches the rider client.
   - `getOrderTrackingData` decrypts and returns `deliveryCode` **only** when `delivery_code_required && order_status === 'out_for_delivery' && !delivery_code_verified_at`. Prior statuses (`pending`, `confirmed`, `preparing`, `ready`) and post-delivery state return `deliveryCode: null`.
3. **Customer tracking view (`src/app/track/order/[id]/page.tsx`, `src/components/OrderTracker.tsx`):** Displays the `"Share this code with your rider at handover"` card (`data-testid="delivery-handover-code-card"`) while `out_for_delivery` and hides it once delivered.
4. **Rider verification (`src/components/rider/DeliveryConfirmationModal.tsx`, `src/app/actions/riderActions.server.ts`):**
   - When `order.delivery_code_required` is `true`, the **Confirm Delivery** modal requires a 6-digit numeric entry (`inputMode="numeric"`, `maxLength={6}`).
   - `markOrderAsDeliveredRider` validates the rider session, assignment, `out_for_delivery` status, `pickup_otp_verified_at`, fresh GPS arrival (`<= 0.2 km`), batch stop-1 ordering, and payout settings, then hashes the entered code with `hashDeliveryCode(code, orderId)` and calls `public.verify_delivery_code(p_order_id, p_rider_id, p_code_hash)` before calling the 3-arg `public.deliver_order`.

## Brute-Force Lockout

- `public.verify_delivery_code` locks the `orders` row `FOR UPDATE`, compares normalized digests, and tracks `delivery_code_attempts`.
- After **5 failed attempts**, `delivery_code_locked_until` is set to `now() + interval '15 minutes'` and subsequent calls return `status = 'locked'` until that timestamp passes.
- Once the lock expires, the next wrong attempt resets the counter to `1`; a matching attempt sets `delivery_code_verified_at = now()`, clears `delivery_code_attempts = 0`, and clears `delivery_code_locked_until = NULL`.

## Owner Override Fallback

- If a customer is unreachable or the rider hits the 15-minute lockout while genuinely at the door, the owner can use **Dispatched card → Override** with a reason of at least **3 characters**.
- `ownerConfirmDelivery` (`src/app/actions/ownerActions.ts`) calls the 5-arg `public.deliver_order(p_order_id, p_rider_id, p_rider_earning, p_override_reason, 'owner')`, which atomically bypasses the unverified handover code requirement inside the transaction and stamps `delivery_override_at`, `delivery_override_reason`, and `delivery_override_by = 'owner'`.
- Calling the 3-arg `public.deliver_order` on an unverified `delivery_code_required = true` order raises `'Delivery code required'`.

## Secret Derivation & Rotation

- `src/lib/deliveryCode.ts` resolves the signing/encryption key using the precedence:
  1. `DELIVERY_CODE_SECRET`
  2. `PICKUP_OTP_SECRET`
  3. `JWT_SECRET`
  It fails closed (`'Delivery code secret is not configured'`) if none is set, and `.env.example` documents `DELIVERY_CODE_SECRET=`.
- **Rotation impact:** Rotating `DELIVERY_CODE_SECRET` invalidates **only** unverified handover codes on currently active (`delivery_code_required = true`, `delivery_code_verified_at IS NULL`) orders — both HMAC verification and `decryptDeliveryCode` will fail for those in-flight orders (owners can resolve them via Owner Override). Already-verified (`delivery_code_verified_at IS NOT NULL`) and already-delivered orders are completely unaffected.

## Legacy & Direct-Insert Orders

- `public.orders.delivery_code_required` defaults to `false`, with check constraint `orders_delivery_code_required_check` requiring `delivery_code_hash IS NOT NULL AND delivery_code_encrypted IS NOT NULL` only when `delivery_code_required = true`.
- Pre-migration rows and direct SQL/fixture inserts that omit `delivery_code_*` default to `delivery_code_required = false` and complete delivery without a customer handover code (`verify_delivery_code` returns `'not_required'`, `deliver_order` allows completion).

## Schema & Verification References

- Migration: [20261127000001_delivery_handover_proof.sql](file:///e:/desktop/go4bite/go4bite-code/supabase/migrations/20261127000001_delivery_handover_proof.sql)
- DB & action integration (VC-4.1 / VC-4.2): [delivery-handover.test.ts](file:///e:/desktop/go4bite/go4bite-code/src/tests/integration/delivery/delivery-handover.test.ts)
- Unit specs (VC-4.1 / VC-4.2 / VC-4.3):
  - [orderActions.deliveryCode.test.ts](file:///e:/desktop/go4bite/go4bite-code/src/tests/unit/actions/orderActions.deliveryCode.test.ts)
  - [riderActions.deliveryCode.test.ts](file:///e:/desktop/go4bite/go4bite-code/src/tests/unit/actions/riderActions.deliveryCode.test.ts)
  - [delivery-code-leak.test.ts](file:///e:/desktop/go4bite/go4bite-code/src/tests/unit/security/delivery-code-leak.test.ts)
  - [trackActions.deliveryCode.test.ts](file:///e:/desktop/go4bite/go4bite-code/src/tests/unit/actions/trackActions.deliveryCode.test.ts)
- End-to-end spec (VC-4.4): [delivery-code.spec.ts](file:///e:/desktop/go4bite/go4bite-code/src/tests/e2e/delivery-code.spec.ts)

