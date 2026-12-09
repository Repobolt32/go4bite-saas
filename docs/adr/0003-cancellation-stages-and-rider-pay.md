---
status: amended
---

# Refund by cancellation stage and rider pay

**Amended by ADR-0012:** stage 0 means before Accept (not a 30-second window); the customer is never charged the gateway fee.

A cancellation is classified as stage 0 (before Accept), stage 1 (accepted, no rider), stage 2 (rider assigned, not dispatched), or stage 3 (dispatched). A customer-caused refund is the order total minus the cancellation fee (the merchant absorbs the gateway fee); stage 2 also refunds the delivery fee, and stage 3 deducts the delivery fee and pays it to the rider once. A customer cancellation before dispatch pays the rider nothing; an owner-caused cancellation pays the rider the delivery fee at the owner's expense. No return-leg pay is added.

**Consequences:** the weekly settlement pays rider earnings only for delivered orders and stage-3 cancelled orders, not stage 1 or 2. The rider's return of cancelled food is enforced by a penalty/debt lock, not by pay. A return left unconfirmed auto-closes after 2 hours with no penalty; the owner can file a penalty within 7 days with evidence. COD cancellations have no gateway-fee deduction.

_Rejected:_ paying the rider for a customer cancellation before dispatch (a wasted-trip fee) because pay starts at dispatch and the cancellation fee is the owner's food-cost cover, not the rider's compensation; paying a separate return leg because the owner would then pay twice for one order.
