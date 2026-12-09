# SYNC-04 — Wire the release window

**Status:** done  
**Blocked by:** 02, 03  
**Wave:** 1  
**Source:** `57e4dfd` (owner bell, accept gate, order list, tracker countdown)

## Goal

An online order reaches the owner only after `paid_at + 30 s`; a COD order after `created_at + 30 s`. Accept is refused inside the window.

## Work

- `src/app/actions/ownerActions.ts`
  - select `paid_at` and `payment_method` in the accept lookup;
  - refuse Accept before `isReleasedToOwner(...)`;
  - keep the tenant settings read (`restaurant_settings_v2`), not `restaurant_settings` id=1.
- Owner bell / confirmed-orders list: exclude orders still inside the release window.
- Owner orders page and dashboard: use the same predicate; do not duplicate window math in the client.
- Customer tracker countdown: anchor the free-cancel timer on `paid_at` for online, `created_at` for COD.
- Unit tests at the action boundary for online, COD, null `paid_at`, and the exact boundary.

## Acceptance

- Accept at 29.9 s is refused; at 30.0 s it succeeds.
- A COD order is anchored on creation even if a stray `paid_at` exists.
- The bell shows no unreleased order.
- Tenant A's settings and orders are used; tenant B's are not.
- No client-supplied timestamp can move the anchor.

## Out of scope

- The 5-minute bell / auto-cancel change (slice-01 ticket 07).
- Any change to `src/lib/auth.ts` or `src/proxy.ts`; if tenant assertion needs it, stop and request approval.

## Comments
