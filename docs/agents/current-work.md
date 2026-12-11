# Current work — updated 2026-12-11

Read this before exploring or continuing implementation. It is the cached answer to
"where are we?", so a fresh session does not need to re-derive it from `git log`,
`gh issue list`, and the spec. Update it at the end of each batch.

## Now

- **Integration target:** `master`, via PR + required checks (`Lint, unit tests, build`, `secret-scan`).
- **Branch:** `feat/s1-04-owner-bell` (off `master` at `53fa3ed2`) — #5 (S1-04 owner bell) code complete,
  gates green, PR being opened and squash-merged.
- **Next step:** merge #5, then branch off updated `master` for #7 (S1-06 post-accept exits).

## Landed on master

| Ticket | PR | Squash commit |
|---|---|---|
| #3 S1-02 tenant-scoped checkout | #29 | `21b8494f` |
| #6 S1-05 cancellation policy | #33 | `23856ed5` |
| #4 S1-03 per-tenant payment capture | #34 | `53fa3ed2` |
| #5 S1-04 owner bell (accept window + reject) | this PR | — |

## Ticket frontier

- **Open issues:** #7–#11 (`ready-for-agent`).
- **Unblocked:** #7 (S1-06 post-accept exits / Unable-to-Fulfil) once #5 lands.
- **Blocked:** #7→#5 · #8→#5,#6 · #9→#5,#8 · #10→#2–#9 · #11→#2–#10.
- **S2–S6:** no tickets exist. S2 spec only: `.scratch/rider-dispatch/spec.md`. S3–S6 are scope bullets in the slice docs.

## Decisions / notes

- **S1-04 session-tenant boundary (2026-12-11):** the admin session is global —
  `signAdminSession()` carries only `{ role, token_version }`, no `restaurant_id` — so S1 asserts
  **path tenant vs order tenant** at the action boundary (`.eq('restaurant_id', tenantId)`; cross-tenant
  reads as not found). The session-level claim (`restaurant_id` in the owner JWT + `assertTenantMatchesSession`)
  is deferred to the later accounts/auth slice. Repository owner chose "proceed with path+order" over
  editing the approval-gated auth modules in S1.
- `.scratch/multi-tenant-saas/issues/` is a stale local mirror; GitHub Issues is the tracker.
- Spec / phase plan: `.scratch/multi-tenant-saas/spec.md` (§9 build order, P1–P6); S1 work spec:
  `.scratch/order-path-cancellation/spec.md`.

## Checks

- During work: touched test files only.
- End of batch / before "done": full gate — `npm run lint`, `npm run typecheck`, `npm run test -- <touched files>`, `npm run verify:static` for tenant code, `npm run build` if runtime behavior changed.
- CI on push is automatic; it costs no tokens.
