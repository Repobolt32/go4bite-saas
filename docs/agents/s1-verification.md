# S1 verification and handoff — 2026-12-11

Ticket: #11 (S1-10). Slice: order path, cancellation, and money
(`.scratch/order-path-cancellation/spec.md`).

## Gates run in this repository

| Gate | Command | Result |
|---|---|---|
| Unit + component suite | `npm run test` | **3439 / 3439 tests passed.** 14 *files* fail collection; every one is an untracked `.scratch/` skill mirror (also fails on `master` before this slice). No file under `src/` fails. |
| Typecheck | `npm run typecheck` | Clean (`tsc --noEmit`, exit 0). |
| Lint | `npm run lint` | 0 errors in tracked `src/`. All 50 reported errors are in untracked `.scratch/` mirrors; tracked `src/` reports warnings only. |
| Build | `npm run build` | Exit 0. |
| Static + tenant gates | `npm run verify:static` | All static gates passed; `R1`, `R2`, `R3` (now including `create_order_with_items`), `R9` passed. |
| Touched tests | `npm run test -- <files>` | Green for every file touched by #5, #7, #8, #9, #10. |

### DB suite and schema types — environment limitation

`npm run test:integration` and `npm run db:types` need a throwaway Supabase that
has every migration applied. The project currently configured in `.env`
(`bgwzvaprkorvfzxdigpj`) is behind the S1 migrations: it has no
`restaurant_settings_v2.cancellation_fee_type`, no `orders.paid_at`, and no
`orders.utf_*`. The A-vs-B suite therefore fails **loudly in `beforeAll`**
(`settings seed failed: Could not find the 'cancellation_fee_type' column`)
rather than silently passing; CI's integration job is configured to skip.

A clean-DB run is the acceptance step that still needs doing:

```bash
# against a NEW throwaway project (never a live deployment)
node scripts/apply_migrations.mjs
npm run test:integration
npm run db:types        # regenerate src/types/database.types.ts
npm run demo:s1 -- --confirm-throwaway
```

`npm run demo:s1` runs the verbose A-vs-B suite and tees the transcript to
`.scratch/s1-demo-transcript.txt`. It refuses to start without
`--confirm-throwaway`.

## Payment and webhook approval (ticket #4, S1-03)

Recorded 2026-12-11, approved by the repository owner in the implementing
session. Scope:

- `src/lib/razorpay.ts`
- `src/lib/razorpayCredentials.ts`
- `src/app/api/webhook/razorpay/**`
- `src/app/actions/paymentSettingsActions.ts`

Approved work: per-tenant credential resolution, tenant-scoped webhook
signature verification, and tenant-scoped payment settings. Auth modules were
not edited. If approval is withdrawn, tenant B's online-payment path must be
reverted to blocked rather than faked.

The original record lives at `.scratch/order-path-cancellation/payment-approval.md`.

## Scripted demo coverage

The demo is `src/tests/integration/tenancy/a-vs-b-isolation.live.test.ts`
(driven by `npm run demo:s1`). It provisions A and B together for every
assertion; nothing passes with tenant B absent.

| Acceptance item | Where it is proven |
|---|---|
| Two-tenant isolation | `checkout and order creation`, `read isolation`, `owner transitions refuse an order from another tenant` |
| Tenant B payment under B's keys | `payment webhook isolation` (B's secret cannot verify A's event; A's event leaves B untouched) plus per-tenant refund clients |
| 30 s release + 5 min bell | `auto-cancel SQL` (backdated `confirmed` order, `accepted_at` guard) and the S1-04 owner-bell unit suite |
| Stage 0 / stage 1 cancels | `cancellation money matrix` first two cases |
| Reject, Unable-to-Fulfil, dashboard cancel | matrix cases 3–5 |
| Auto-cancel | `auto-cancel SQL (real function, backdated rows, rolled back)` |
| COD | matrix COD case (no refund, no fee, order closes) |
| Cross-tenant not found | preview, tracking, owner list, owner transitions |
| Preview transparency | every matrix case asserts preview == stored refund == provider refund; no gateway deduction |
| Per-tenant idempotency | checkout case (same key at A and B → two orders) |

Unit-level money matrix (fee type, clamps, stage 0, actor attribution) lives in
`src/tests/unit/cancellation.test.ts`.

Regression guard against a raw post-Accept cancel:
`src/tests/unit/actions/adminActions.test.ts` — “S1-06 regression guard: refuses
a raw post-accept cancel from %s” for `preparing`, `ready`, `out_for_delivery`.

## Skipped tests

- No money test is skipped at the unit level.
- The live suite is `describe.skipIf(!live)`: it skips only when no database is
  configured (CI), never when a database is present but missing migrations
  (that fails in `beforeAll`).
- Playwright/E2E was not added or changed; the browser suite is out of scope
  for this slice, per the spec.
