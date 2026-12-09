---
status: accepted
---

# Batching stays owner-combined, max two orders

A rider may carry at most two orders. The owner combines an unassigned ready order onto a rider already holding one, only when a real two-stop route exists and the later stop's batched ETA stays within the solo ETA plus ten minutes and within the promise. Each stop pays its own delivery fee, with no trip discount and no dead-mile term. A pre-dispatch cancellation dissolves the batch and restores the survivor's solo pay; a post-dispatch cancellation changes nothing, and the cancelled stop's delivery fee is paid once. After a post-dispatch cancellation, the rider finishes the survivor first, then returns the cancelled food; the return timer starts after the survivor is delivered.

**Consequences:** batching is a manual owner decision, not an algorithmic auto-batcher; the owner sees the recommendation and chooses. The stage-3 cancellation rules apply per stop.

_Rejected:_ automatic batching by the platform for v1 because the owner knows the kitchen's readiness and the rider's position, and an auto-batcher adds failure modes the pilot cannot support.
