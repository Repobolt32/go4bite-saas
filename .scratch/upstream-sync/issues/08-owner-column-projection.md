# SYNC-08 — Owner query column projection (optional)

**Status:** done  
**Blocked by:** 01  
**Wave:** 1 (optional)  
**Source:** `5f1f1e7` (`perf(owner): select rendered columns only and poll via updated_at cursor`)

## Goal

Cut owner dashboard payload without changing behavior: select only rendered order columns, and poll with an `updated_at` cursor.

## Work

- Port `src/lib/ownerOrderColumns.ts` and its unit test.
- Apply the projection to owner order list/dashboard queries.
- Keep the tenant filter (`restaurant_id`) on every query; the helper must not become a place where scoping is lost.
- Port the `updated_at` cursor only if it fits the current polling code; otherwise take the projection alone.

## Acceptance

- Owner dashboard renders the same data.
- Every projected query still filters by the caller's tenant.
- Egress test asserts `paid_at` (and the rest of the rendered set) is selected.
- No query selects `*` in the owner list.

## Drop rule

If this conflicts with S1 owner work, drop it from Wave 1, mark the ledger row `deferred`, and revisit after S1. Performance is not a launch gate.

## Comments
