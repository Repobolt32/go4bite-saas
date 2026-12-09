# 03: Per-tenant online payment capture (approval-gated)

**What to build:** An online payment at either tenant is verified and captured using that tenant's own Razorpay credentials, and the order is marked paid with a server-written capture time. A webhook event signed with one tenant's secret cannot verify another tenant's payment. The webhook identifies the order tenant read-only before any side effect, verifies the signature with that tenant's secret, and only then mutates state.

**Spec:** [../spec.md](../spec.md)

**Blocked by:** 01 (tenant-owned order graph), 02 (tenant-scoped checkout)

**Status:** ready-for-agent

- [ ] Explicit approval to edit the payment and webhook files is recorded before work starts; if approval is refused, tenant B's online-payment demo is blocked, never faked.
- [ ] Credential resolution is by order tenant; environment keys remain only the deployment tenant's fallback and do not authorize another tenant.
- [ ] The customer payment callback is verified with the order tenant's key secret; a signature made with another tenant's keys is rejected.
- [ ] The webhook resolves the order tenant read-only from the Razorpay order or payment id before any side effect, loads that tenant's webhook secret, verifies the signature, and only then processes with the expected tenant asserted.
- [ ] No state is mutated before signature verification. Unknown orders, tenant mismatches, and bad signatures make no state change.
- [ ] B's payment verifies under B's keys and sets the order paid and confirmed with a server-written capture time.
- [ ] A's webhook secret cannot verify B's event.
- [ ] No auth-module edits are required.
