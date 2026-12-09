# 06: Post-accept exits: Unable-to-Fulfil only

**What to build:** After Accept the owner has no one-tap cancel. The only owner exit is an audited Unable-to-Fulfil with a reason and a full refund, offered as a secondary, confirm-twice action. It is available only on accepted preparing or ready orders with no rider. Dashboard and admin cancel remain only before Accept and are full refunds.

**Spec:** [../spec.md](../spec.md)

**Blocked by:** 04 (owner bell: accept window and reject)

**Status:** ready-for-agent

- [ ] Unable-to-Fulfil before Accept is refused; Reject is the pre-Accept exit.
- [ ] Unable-to-Fulfil succeeds on accepted preparing or ready orders with no rider; it is not offered with a rider or after dispatch.
- [ ] Unable-to-Fulfil records the owner, reason, `utf_at`, `utf_by`, and `utf_reason`, and refunds in full with no customer fee.
- [ ] Unable-to-Fulfil is a secondary, confirm-twice action, never a one-tap cancel.
- [ ] The generic dashboard transition no longer allows cancel from preparing, ready, or out for delivery.
- [ ] Dashboard and admin cancel remain available only before Accept and are full refunds; they are refused after Accept.
- [ ] Platform-admin force-cancel remains unavailable in this feature.
