# SYNC-06 — Itemised cancel preview UI

**Status:** deferred → S1 ticket 06  
**Blocked by:** 05  
**Wave:** 1  
**Source:** `759ee70` (tracking layouts + itemised cancel sheet), `8dcfe01` (cancel preview itemisation; UI only)

## Goal

Show the customer exactly what they get back before they cancel: order total, cancellation fee, gateway deduction, delivery refund/retention, and net refund. The preview must call the same function as the actual cancel.

## Work

- Port presentation from `OrderTracker.tsx`, `TrackerSheet.tsx`, and the track order page.
- Wire the sheet to the fork's `computeCancellationRefund` / `computeOrderCancellation` with the tenant policy from `loadCancellationPolicy` (slice-01 ticket 04).
- Show the gateway fee as a separate line, not folded into the cancellation fee.
- Keep the stage-0 copy distinct from stage-1+.
- Port the cancelled-orders queue classification (`6a9117f`) only where it is display-only.
- Add component tests: stage 0, stage 1, percentage fee, flat fee, COD (no gateway line), owner-cancel (no fee lines).

## Acceptance

- Preview numbers equal the stored `cancellation_refund_amount` and the provider refund for the same order.
- The sheet names every deduction; no round-number hiding.
- No stage 2/3 behavior is introduced in S1.
- Mobile and desktop layouts render at 16 px gutters with no horizontal scroll.

## Out of scope

- Stage 2/3 refund math and returns (S2).
- New tracking map/ETA features (`48`/`54` beyond the cancel sheet).

## Comments
