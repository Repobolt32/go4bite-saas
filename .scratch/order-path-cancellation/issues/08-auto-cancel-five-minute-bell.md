# 08: Auto-cancel: 5-minute bell, full refund

**What to build:** An unaccepted order auto-cancels five minutes after release with a full refund, using `COALESCE(paid_at, created_at) + 30 seconds + 5 minutes` as the anchor. An accepted but unassigned order that goes stale auto-cancels as an owner-caused full refund. COD auto-cancels with no refund. Abandoned unpaid online orders keep the cleanup at a fixed five minutes, and the late-capture revive path stays.

**Spec:** [../spec.md](../spec.md)

**Blocked by:** 04 (owner bell: accept window and reject), 07 (cancellation money)

**Status:** ready-for-agent

- [ ] An unaccepted confirmed order auto-cancels at release plus five minutes with a full refund; the anchor is `COALESCE(paid_at, created_at) + 30 seconds + 5 minutes`.
- [ ] Auto-cancel records `cancelled_by = 'auto'` and stage 0; paid online orders become `requires_refund` with the full captured amount, and COD orders become `failed` with no refund.
- [ ] An accepted or rejected order is never cancelled by the bell path.
- [ ] A stale accepted but unassigned `preparing` or `ready` order auto-cancels past its prep deadline plus grace with a full refund and no fee.
- [ ] Abandoned unpaid online `created` orders keep their cleanup at a fixed five minutes and are tenant-scoped.
- [ ] The late-capture revive path is preserved.
- [ ] The existing 30-second scheduler is reused.
- [ ] The owner no longer configures the auto-reject window at runtime; the window is fixed at five minutes and the column remains for a future setting.
