# SYNC-07 — Four-digit pickup and handover codes

**Status:** done  
**Blocked by:** 01  
**Wave:** 1  
**Source:** `1833d95` (`fix(order-codes): make handover and pickup codes 4 digits`)

## Goal

Align rider-facing codes with the product decision: 4-digit pickup and handover codes, generated and verified server-side.

## Work

- Port `src/lib/pickupCode.ts` and `src/lib/deliveryCode.ts` changes.
- Update `PickupCodeDisplay`, `PickupCodeEntry`, and their tests.
- Confirm the code length is a single constant, not per-tenant config; if upstream added tenant/config coupling, keep the fork's tenant settings path.
- Verify rate-limit/lockout behavior is unchanged.

## Acceptance

- Generated codes are exactly 4 digits.
- Verification accepts a 4-digit code and rejects shorter/longer input.
- Existing lockout and attempt-count tests pass.
- No change to code storage/encryption.

## Out of scope

- Pickup OTP flow changes (S2).
- Any change to rider auth.

## Comments
