# Phase 3 — Wave 2 import (security / integration batch)

**Commit range:** `1f8bf31..85e9e30`
**Workflow:** Actions → Source import → `phase=wave2`
**Precondition:** Wave 1 merged to `master`; `git merge-base(master, 85e9e30)`
must equal `1f8bf31`.

## What the workflow has already done when the agent starts

1. Full-history checkout of `master`.
2. Fetched source A into a temporary remote, then removed it.
3. Asserted `merge-base(master, 85e9e30) = 1f8bf31` (no graft needed — Wave 1
   already connected the histories).
4. Created branch `import/source-common-wave2-r<run>` from `origin/master`.
5. `git merge --no-commit --no-ff 85e9e30`.
6. Applied `.github/import/exclusions.list`.
7. Left remaining conflicts in `$RUNNER_TEMP/merge-conflicts.txt`.

## Agent tasks

1. Resolve remaining conflicts with the same protocol as Wave 1.
2. **Rekey TOTP to tenants.** `owner_totp` and `owner_recovery_codes` must be
   keyed by `restaurant_id`; `consume_totp_step` and the recovery RPCs take the
   tenant; `auth_throttle` keys include the tenant. Two tenants may enrol the
   same phone/secret independently without colliding.
3. **Keep the approval-gated auth/webhook/razorpay changes reviewable.** They
   are imported but must be listed in the PR as requiring approval:
   `src/lib/auth.ts`, `src/lib/jwtSecrets.ts`,
   `src/app/actions/authActions.ts`, `src/lib/supabaseAdmin.ts`,
   `src/app/api/webhook/razorpay/**`, `src/app/actions/paymentSettingsActions.ts`,
   and auth logic in `src/proxy.ts`. Do not weaken existing tenant checks.
4. **Wire delivery handover code** with the sealed-secret helper from A; the
   code is per-order and tenant-scoped.
5. **Build tracking links from the request host + tenant slug:**
   `https://<host>/<slug>/t/<token>`. Never from a hardcoded deployment URL or
   a client-supplied slug.
6. **Merge the WhatsApp outbox** with deployment-level credentials for now
   (per-tenant credentials are later work). Preserve idempotency keys and
   tenant scoping; no cross-tenant sends.
7. **Merge the webhook ledger lifecycle and replay** without double-processing;
   the replay path is tenant-scoped.
8. **Apply the order-items snapshot guard** after confirming the dependency
   order below.
9. **Merge `vercel.json` cron lists** (B's + A's) and adapt
   `scripts/verify-scheduler.mjs`; keep B's tenant-related crons.
10. **Merge CI files** (`security.yml`, lockfile fixes, Next/eslint bumps) after
    reading `node_modules/next/dist/docs/` for breaking changes. Do not edit
    `.github/workflows/source-import.yml`.
11. **Regenerate `package-lock.json`**; do not hand-edit.
12. **Run the gates you can** (same policy as Wave 1): lint, verify:static, and
    unit tests must pass; typecheck/build may fail only on types the merged
    migrations introduce. Do not hand-edit `database.types.ts`. Commit locally.

## Type-failure policy

The workflow regenerates `src/types/database.types.ts` from the merged schema
after your commit. Do not hand-edit it and do not hand-add columns. If
`typecheck`/`build` fails **only** on types introduced by the new migrations,
commit and note it. Every other type/lint/test failure must be fixed.

## Migration renumbering and dependency order (wave 2)

| Source A file | New file in B | Notes |
|---|---|---|
| `20261101000001_webhook_event_status_lifecycle.sql` | already in B from Wave 1 | Do **not** rename or duplicate; Wave 1 imported it under its original name. |
| `20261122000000_raise_auto_reject_default.sql` | unchanged | Per-tenant default via `restaurant_settings_v2`. |
| `20261122000001_webhook_event_processed_note.sql` | unchanged | Depends on `20261101000001` (imported in Wave 1). |
| `20261122000002_create_order_items_snapshot_guard.sql` | unchanged | Depends on the order-items schema. |
| `20261127000001_delivery_handover_proof.sql` | unchanged | Depends on `...000002`. |
| `20261127000002_auth_hardening.sql` | unchanged | **Adapt**: rekey `owner_totp`/`owner_recovery_codes` by `restaurant_id`; `consume_totp_step` and recovery RPCs take the tenant; `auth_throttle` keys include tenant. |
| `20261127000003_whatsapp_outbox.sql` | unchanged | Depends on `...000001`; credentials remain deployment-level. |

Dependency order: `20261101000001` → `20261122000000` → `20261122000001` →
`20261122000002` → `20261127000001` → `20261127000003`; `20261127000002`
independent of the handover/outbox chain.

Pickup chain already imported in Wave 1: `...000004` → `...000005` →
`20261112000100`.

## Approval gates

This phase touches every approval-gated auth/webhook/razorpay file. The PR is
opened as a **draft** and must not leave draft state until a human has:
- reviewed the tenant keying of TOTP, recovery codes, and `auth_throttle`;
- reviewed tracking-link construction (host + slug + token, no client input);
- reviewed the webhook replay path for double-processing and tenant scoping;
- confirmed the WhatsApp outbox cannot send across tenants;
- confirmed no secrets or real credentials were imported.

## Behaviour-based verification criteria

| ID | Behaviour | Verification | Pass condition |
|---|---|---|---|
| V3.1 | Wave 2 merges on top of the Wave 1 history. | Merge second parent is `85e9e30`; merge-base is `1f8bf31`. | Both asserted. |
| V3.2 | Two tenants can enrol and use TOTP independently. | Integration: enrol A and B with different secrets; login A in A's session; B unaffected; recovery code for A cannot unlock B. | Tests pass. |
| V3.3 | Replaying a used TOTP step fails. | Submit the same step twice. | Second rejected; no throttle bypass. |
| V3.4 | Auth throttling is tenant-scoped. | Hammer A's login failure limit; B's login still works. | A throttled, B unaffected. |
| V3.5 | Password policy is enforced server-side. | Weak password rejected on the server regardless of client. | Rejected with no account mutation. |
| V3.6 | Delivery handover code is per-order and tenant-scoped. | Rider completes delivery only with the order's code; A's code cannot complete B's order. | Tests pass. |
| V3.7 | Tracking links are tenant- and token-correct. | Open `/<slug>/t/<token>`; wrong slug/wrong token fails; URL derives from the request host. | Tests pass. |
| V3.8 | WhatsApp outbox is idempotent and tenant-scoped. | Enqueue twice → one send; A's outbox never sends B's message. | Tests pass. |
| V3.9 | Webhook replay is safe. | Replay a processed event → no duplicate state change; tenant A's replay cannot mutate B. | Tests pass. |
| V3.10 | Order-items snapshot cannot be mutated after placement. | Attempt update/delete on a snapshotted item. | Blocked by the guard. |
| V3.11 | Auto-reject default is per tenant. | Set A and B defaults; A's orders use A's. | Integration pass. |
| V3.12 | CI workflows merge B's required jobs with A's, dropping nothing. | Diff `.github/workflows/` against `origin/master` and the merge inputs. | Every B job still present; no clone/license job imported. |
| V3.13 | The merged cron schedule is valid. | `npm run verify:scheduler` after the `vercel.json` union. | Exit 0; B's and A's crons present. |

## Exit criteria

- All V3 behaviour VCs pass.
- Workflow quality gates (lint, typecheck, unit, build) exit 0.
- Types regenerated from the merged schema; `verify:static` green.
- Draft PR reviewed; approval-gated files signed off; human merges with a merge
  commit (no squash).
- Delete local `refs/replace/*` (ephemeral runner refs were never pushed).

## Rollback

- Before merge: close the PR, delete the branch.
- After merge: revert the Wave 2 merge commit (`git revert -m 1 <sha>`); Wave 1
  remains. Full reset remains `pre-import-2026-11-30`.
