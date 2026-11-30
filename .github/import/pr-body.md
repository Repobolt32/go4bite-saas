## Source import — {{PHASE}}

Automated import of common product work from `Repobolt32/go4bite` into the
multi-tenant fork.

- Phase: `{{PHASE}}`
- Branch: `{{BRANCH}}`
- Exclusions: `.github/import/exclusions.list`
- Runbook: `.scratch/multi-tenant-saas/import/`
- Tenancy gate: `npm run verify:static` + `src/tests/integration/tenancy/**`

### Before this PR may merge

- [ ] `ci.yml` quality job green (lint, typecheck, verify:static, unit, build).
- [ ] DB verification green: full migration chain on a throwaway DB,
      regenerated types committed, integration suite (including A-vs-B tenant
      isolation) passing.
- [ ] E2E smoke green through `/<slug>` URLs.
- [ ] Tenant core is byte-identical to `master` (guard output in the job log).
- [ ] No clone/license code, A-only assets, or agent/planning trees imported.
- [ ] Approval-gated files reviewed if touched: `src/lib/razorpay.ts`,
      `src/lib/razorpayCredentials.ts`, `src/app/api/webhook/razorpay/**`,
      `src/app/actions/paymentSettingsActions.ts`, `src/lib/auth.ts`,
      `src/lib/jwtSecrets.ts`, `src/app/actions/authActions.ts`,
      `src/lib/supabaseAdmin.ts`, tenant/auth logic in `src/proxy.ts`.
- [ ] Destructive migration explicitly approved:
      `20261112000100_drop_awaiting_pickup_otp_status.sql`.
- [ ] Merge with a merge commit (squash disabled) so the imported second parent
      survives.

This PR is opened as a draft by the import bot. Do not mark it ready or merge it
until every box above is checked.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
