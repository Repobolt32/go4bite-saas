# 04: Owner bell: accept window and reject

**What to build:** The owner sees a released order for five minutes and can either accept it or reject it with a reason that triggers a full refund. Accept is refused before the release window and after the bell. Reject is a bell action only: it is available on a released `confirmed` order, refused inside the release window and after the bell. Dismiss changes nothing.

**Spec:** [../spec.md](../spec.md)

**Blocked by:** 02 (tenant-scoped checkout), 03 (per-tenant online payment capture)

**Status:** ready-for-agent

- [ ] The release anchor is `COALESCE(paid_at, created_at)` for online orders and `created_at` for COD.
- [ ] Accept inside the 30-second release window is refused with a stable message; accept after the window succeeds.
- [ ] Accept after the 5-minute bell is refused and the order is left for auto-cancel.
- [ ] Reject is available only on a released `confirmed` order; it is refused inside the release window and after the bell.
- [ ] Reject requires a reason, records owner attribution, refunds in full for online orders, and leaves COD with nothing to refund.
- [ ] Dismiss leaves the order unchanged.
- [ ] The web bell and the Electron popup both offer Reject; neither offers a raw post-Accept cancel.
- [ ] Cross-tenant accept or reject reports not found.
- [ ] A concurrent accept and reject results in one winner and one state-changed response.
- [ ] The owner session's tenant is asserted against the path and order tenant at the action boundary, with no auth-module edits.
- [ ] Only Accept and Reject act on a confirmed order; after the bell it is left to auto-cancel.
