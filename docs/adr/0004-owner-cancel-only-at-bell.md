---
status: accepted
---

# The owner may cancel only at the bell

The owner's cancel right ends at Accept. Before Accept, a released confirmed order can be rejected with a full refund. After Accept, the owner cannot cancel; the exits are a customer cancellation, an automatic cancellation of a stale unassigned order, an owner Unable-to-Fulfil declaration, or a platform-admin force-cancel. Unable-to-Fulfil is a costly failure declaration, not a cancel button: it requires a reason, is audited, is available only after Accept and before Dispatch (stages 1–2), and gives a full refund with the owner bearing the gateway fee and the rider's delivery fee. It carries no separate strike beyond those costs. After dispatch, only the customer or platform admin can cancel. Platform-admin force-cancel is the emergency override and is also audited.

**Consequences:** a kitchen failure after Accept has a legal exit without reopening the owner's arbitrary cancel right. A failed refund older than 24 hours pauses new orders for that tenant until the owner tops up the payment account.

_Rejected:_ allowing the owner to cancel from preparing, ready, or out_for_delivery (the repo's current transition map) because it lets the owner abandon a committed order after the customer's free window has closed.
