# Reboot — Matt Pocock-native workflow (2026-12-04)

Status: in progress

## Goal

Reset the **process artifacts** to Matt Pocock-native, not the code. Keep the
multi-tenant foundation (128 migrations, `tenantDb`, 3,301 passing tests, import
merge). Retire the Superpowers-era phase labels (P1–P6) and horizontal tickets.

## Decisions (agreed 2026-12-04)

- Remove legacy artifacts outright; git history stays the recovery path. Live
  carry-over items are preserved in this plan.
- Keep `.scratch/multi-tenant-saas/spec.md` as the architecture reference; mine
  its locked decisions into `GLOSSARY.md` + `docs/adr/` via `/domain-modeling`.
- Keep the import runbooks and `source-plan.md` (re-import procedure) and the
  `petpooja-pos/` spec/plan.
- Ticket zero is green CI, before the cycle's implementation phase.
- No push without explicit human sign-off. The 62 unpushed commits contain the
  approval-gated auth/webhook/Razorpay changes.
- New work uses feature slugs, not P-numbers.

## Ticket zero — green CI

- [x] Diagnose CI: npm 10.9.9 rejects the npm-11-generated lockfile
      (missing `@emnapi/runtime@1.11.3`, `@emnapi/core@1.11.3`,
      `@emnapi/wasi-threads@1.2.3`).
- [x] Regenerate `package-lock.json` with npm 10.9.9.
- [x] Verify `npx npm@10.9.9 ci --dry-run --ignore-scripts` passes.
- [x] Switch `.github/workflows/build-apk.yml` install from `npm install` to
      `npm ci --ignore-scripts`.
- [x] Run local gates (`npm run typecheck`).
- [x] Commit locally (no push).
- [ ] Human: decide push / PR. After the push, confirm CI, Security Scan, and
      Build Android APK are green.

## Cycle

- [ ] 1. `/grill-me` — destination, non-goals, constraints for the next
      milestone.
- [ ] 2. `/domain-modeling` — `GLOSSARY.md` + `docs/adr/` from spec §1 locked
      decisions.
- [ ] 3. `/improve-codebase-architecture` — scoped, time-boxed to the order
      graph / `tenantDb` / RPC seam.
- [ ] 4. `/to-spec` — focused spec for the next milestone; use `/wayfinder`
      instead if the whole remaining SaaS is still the destination.
- [ ] 5. `/to-tickets` → `/triage` → `/implement-spec` (or `/implement`) →
      `/code-review` → `/pr`.

## Carry-over from the legacy tracker (do not lose)

- Security: rotate leaked keys and purge git history — unverified since
  2026-10-31; re-check before launch.
- Product: force-close penalty/evidence, pending-return SLA, cancelled-after-
  pickup payout, owner order alert, Maps quotas/budget alert, terms/privacy,
  WhatsApp/SMS confirmation.
- Import approvals: V2.5 `rider_settlements` key; approval-gated auth/webhook/
  Razorpay files.
- Env blockers for integration/E2E: Maps API key 403,
  `NEXT_PUBLIC_ENABLE_COD=false`, license env unset.

## Legacy artifacts removed (2026-12-04)

- `.scratch/{saas-p2,product,repo-tooling,security}` ticket sets
- `.scratch/plans/*.md`
- `docs/HANDOFF-phase3-2026-11-27.md`, `docs/HANDOFF-phase4-2026-10-27.md`

Git history retains all of them; the live carry-over is listed above.
