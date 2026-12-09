# SYNC-03 — Release-window helper

**Status:** done  
**Blocked by:** 01, 02  
**Wave:** 1  
**Source:** `57e4dfd` (`src/lib/releaseWindow.ts`)

## Goal

One pure helper that answers: when does a paid order become visible/acceptable to the owner?

## Work

- Port `src/lib/releaseWindow.ts` as-is:
  - `resolveReleaseAnchorMs(order)` — COD → `created_at`; online → `paid_at`, coalescing to `created_at` only for legacy rows.
  - `resolveReleaseAtMs(order, windowSeconds)`.
  - `isReleasedToOwner(order, windowSeconds, nowMs)` — inclusive boundary.
- Pass `CANCEL_FREE_WINDOW_SECONDS` from `src/lib/cancellation.ts`; do not re-derive a window.
- Add unit tests for: online anchor, COD ignores `paid_at`, null timestamps, 29.9 s no / 30.0 s yes, custom window.

## Acceptance

- Helper has no server-only imports and no tenant assumptions.
- Tests cover the boundary exactly.
- No caller wired yet.

## Out of scope

- Owner accept gating and bell filtering (SYNC-04).

## Comments
