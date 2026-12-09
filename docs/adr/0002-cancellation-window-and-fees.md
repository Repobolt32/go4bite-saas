---
status: amended
---

# Customer cancellation window and fee

**Amended by ADR-0012:** the free-cancel boundary is Accept, not 30 seconds; the gateway fee is never passed to the customer; v1 treats the fee as one GST-inclusive amount.

A customer may cancel without a cancellation fee within 30 seconds of payment capture for online orders, or order creation for COD. After that window, the owner sets a flat or percentage cancellation fee on the food subtotal excluding GST, defaulting to 40%; the customer also bears the original gateway fee on online orders. An owner rejection at the bell, an automatic cancellation, a platform cancellation, or an owner Unable-to-Fulfil is a full refund with the owner bearing the gateway fee and any rider cost. Timeline: the order is confirmed, the 30-second release window runs, the bell then rings for 5 minutes, and if the owner has not accepted by the end of that window the order auto-cancels with a full refund; the owner bears the gateway fee. The bell stops early when the owner accepts or rejects.

**Consequences:** the platform guarantees the owner against gateway and rider costs, not against food cost. If the cancellation fee is lower than the owner's food cost, the owner absorbs the difference; the platform cannot debit the customer after the fact. The fee is the owner's only lever to cover food risk.

_Rejected:_ a platform-set flat penalty (Zomato/Swiggy style) because the restaurant is the merchant of record and knows its own food cost; a fee-free window longer than 30 seconds because it lets customers cancel after the kitchen has committed. _(The second reason is superseded by ADR-0012: the kitchen has not committed before Accept, and free cancellation now runs until Accept.)_
