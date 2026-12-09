# 07: Cancellation money: free until Accept, gateway absorbed

**What to build:** A customer cancel before Accept is a full refund. After Accept, before any rider, the customer pays only the cancellation fee. Every owner-caused cancel is a full refund. The stage resolver uses the server-recorded acceptance time: stage 0 is not accepted, stage 1 is accepted with no rider, and stages 2 and 3 stay dormant in this feature. The payment-gateway fee never reaches the customer, and the preview, stored refund, and provider refund agree to the paise.

**Spec:** [../spec.md](../spec.md)

**Blocked by:** 04 (owner bell: accept window and reject), 05 (cancellation policy setting)

**Status:** ready-for-agent

- [ ] Stage 0 online refund equals the full captured amount.
- [ ] Stage 1 online refund equals the paid amount minus the policy fee, with no gateway deduction.
- [ ] The stage resolver takes the server-recorded acceptance time; stage 0 means not accepted, stage 1 means accepted with no rider; stages 2 and 3 remain defined but dormant.
- [ ] Owner reject, Unable-to-Fulfil, dashboard/admin cancel, and auto-cancel refund in full.
- [ ] A COD customer cancel creates no refund and no collectible fee; the order closes.
- [ ] Refund execution, recovery, and webhook close-out stop netting the gateway fee and execute the stored cancellation refund amount as-is.
- [ ] The preview, stored refund, and provider refund agree to the paise.
- [ ] A refund for an A order uses A's credentials, including the recovery path, and never touches B's order.
- [ ] No gateway-fee line appears anywhere: the cancel preview, the customer tracker, and the post-cancel order page show only the fee and refund.
