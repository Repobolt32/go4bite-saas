# 05: Owner cancellation policy setting

**What to build:** The owner sets a flat or percentage cancellation fee, defaulting to 40% of food value excluding GST. The policy loader returns the type and value and fails open to percentage 40 on a missing or invalid setting. The fee applies only to customer-caused cancellations after Accept. The customer sees exactly the fee and refund that the system applies, before confirming a cancellation.

**Spec:** [../spec.md](../spec.md)

**Blocked by:** 01 (tenant-owned order graph)

**Status:** ready-for-agent

- [ ] A fresh tenant defaults to 40% of food value excluding GST.
- [ ] The policy loader returns `{ type, value }` and fails open to `{ percentage, 40 }` on a missing or invalid setting.
- [ ] A 100% percentage fee is capped at the food subtotal, never the delivery fee or order total; the percentage is applied to the discounted food subtotal.
- [ ] A flat fee is capped at the order total.
- [ ] Stage 0 always charges zero, and the fee is charged only when `cancelled_by = customer`.
- [ ] The applied fee is stored on the order alongside the cancellation stage and refund amount.
- [ ] The preview, stored fee, stored refund, and applied refund are the same number, because the preview and the cancel call use the same policy and calculation.
- [ ] The cancel confirmation shows the exact deduction and refund amount before the customer confirms, and the order page after cancellation shows the same fee and refund.
- [ ] Settings round-trip the fee type and value for the tenant.
- [ ] No GST line or GST split is shown on the fee in this version.
