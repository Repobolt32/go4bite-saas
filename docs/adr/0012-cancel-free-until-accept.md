---
status: accepted
---

# Cancel is free until the owner accepts; the fee is the only deduction

The customer's free-cancellation boundary is **Accept**, not a 30-second timer. Until the owner accepts (covering both the 30-second release window and the 5-minute bell), a customer cancel is a full refund. After Accept, at stages 1–3, the cancellation fee applies: flat or percentage of the food subtotal excluding GST, default 40%, capped at the food subtotal. Owner reject, auto-cancel, admin cancel, and Unable-to-Fulfil are always full refunds with no customer fee.

The customer sees exactly one deduction: the cancellation fee. The payment-gateway fee is absorbed by the merchant and is never passed to the customer at any stage. The cancel confirmation and the order page must show the fee amount and the refund amount, before and after the cancellation.

For v1 the fee is a single rupee amount treated as GST-inclusive for customer-facing math: no GST line is shown or split. The merchant's accountant handles remittance. Revisit post-MVP.

**Consequences:** the merchant absorbs the gateway fee on a free cancel (roughly 2% of the order); the cancellation fee covers it once the order is accepted. The rule is explainable in one sentence and the refund math is `paid − fee` for every customer cancel.

_Rejected:_ the 30-second fee boundary from ADR-0002 — the kitchen has not committed before Accept, and Zomato and Swiggy both refund in full until the restaurant accepts. _Rejected:_ passing the gateway fee to the customer — the market never itemises it, the cancellation fee already covers the risk, and a second deduction makes the cancel screen confusing in an MVP. _Rejected:_ splitting GST out of the fee in v1 — Circular 178/10/2022-GST makes cancellation charges taxable, but the rate and tax-inclusive base need a CA, and the customer should not see that argument.

This ADR also supersedes the gateway-fee pass-through in ADR-0003 (cancellation stages), ADR-0009 (customer unreachable), and ADR-0011 (batch unreachable): the merchant absorbs the gateway fee in all three.
