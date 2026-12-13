# S4 verification and handoff — 2026-12-13

Ticket: #110 (S4-11). Slice: accounts, tenant auth, and platform provisioning
(parent #99; architecture `.scratch/multi-tenant-saas/spec.md` §9 P4, §D1–D6,
§M6–M7). All ten implementation tickets merged through required checks:
#100→#111, #101→#113, #102→#114, #103→#116, #104→#119, #105→#120, #106→#115,
#107→#117, #108→#112, #109→#121.

## Environment and the one seam

**Correction (2026-12-13, S4 close-out).** The agent run's live evidence was
produced against the workflow's throwaway Supabase
(`http://127.0.0.1:54321`, `bootstrap-result.json` `status: ok`, 97s). That
contradicts the standing owner policy (see `current-work.md`, "S4 database
policy"): no Docker, no `supabase start`, no separate/throwaway Supabase —
behavior scenarios run against the database configured in the environment. A
process not starting Docker itself does not satisfy the criterion when the
workflow provisioned the database with Docker. The env-DB proof below is the
acceptance evidence for criterion 1; the throwaway run is retained only as
historical context (the test code is identical either way).

The suites read `NEXT_PUBLIC_SUPABASE_URL` + `SUPABASE_SECRET_KEY` from the
environment. Every live file provisions its own slug and tenant-tagged rows and
removes only those rows in `afterAll`; no deployment tenant is required.

### Env-DB proof (2026-12-13)

`bgwzvaprkorvfzxdigpj` (the `.env`-configured project) was behind the S1–S4
migrations: `rider_memberships`, `accounts`/`restaurant_members`/
`platform_admins` were missing and `provision_tenant` still had the legacy
4-argument signature. All 18 pending migrations
(`20261210000000_order_graph_tenancy` … `20261213000004_webhook_ledger_tenant`)
were first validated in a rolled-back transaction (18/18 clean, no changes
persisted), then the guarded `webhook_events` ledger was confirmed empty
(0 rows, so the PK swap refuses nothing) and the set was applied in one
transaction. No destructive data statement runs at apply time: the settlement
`DELETE` is inside the `purge_rider_offer_rejections` function body.

Result of the command below against the env DB: **7 files / 31 tests passed**
(53.98s), no Docker, no `supabase start`. The run left 8 orphan `accounts`
rows (emails `owner+zz…@example.test`, no remaining memberships) from
`customer-session-binding`/`payment-secrets-isolation`, which delete their
restaurant but not the provisioned account. Those 8 rows — created by this run
only — were deleted after the run; pre-existing `@example.test` accounts were
not touched.

## Gates run in this repository

| Gate | Command | Result |
|---|---|---|
| Lint | `npm run lint` | 0 errors (6 pre-existing warnings in untouched files). |
| Typecheck | `npm run typecheck` | Clean (`tsc --noEmit`). |
| Static + tenant gates | `npm run verify:static` | All static gates and all R1–R13 + S4-10 tenant gates PASS. |
| Unit/component suite | `npm run test` | **3769 tests passed**, exit 0. |
| Database replay + SQL invariants | `npm run test:db` | **3 / 3 passed** — 141 migrations replay from zero; S4-09 sweeps/rider-cap invariants pass. |
| Build | `npm run build` | Exit 0. |
| Build secret scan | `npm run verify:build-secrets` | PASS. |
| Full gate | `bash scripts/ci/verify.sh` | PASS. |

## Live two-tenant suite (acceptance criteria 1 and 3)

Command used for the slice evidence:

```bash
npm run test:integration -- \
  src/tests/integration/tenancy/admin-auth.live.test.ts \
  src/tests/integration/tenancy/restaurant-switcher.live.test.ts \
  src/tests/integration/tenancy/rider-session-binding.live.test.ts \
  src/tests/integration/tenancy/customer-session-binding.live.test.ts \
  src/tests/integration/tenancy/platform-provisioning.live.test.ts \
  src/tests/integration/webhook-path-isolation.live.test.ts \
  src/tests/integration/tenancy/payment-secrets-isolation.live.test.ts
```

Result: **7 files / 31 tests passed** against the env-configured DB
(`bgwzvaprkorvfzxdigpj`, 2026-12-13 close-out; see "Env-DB proof" above). The
same command had previously passed 31/31 against the agent workflow's
throwaway Supabase — recorded in the correction above and not used as the
criterion-1 evidence. `payment-secrets-isolation.live.test.ts` was added by
this ticket so the sealed-secret acceptance is two-tenant and needs no
deployment tenant.

| Acceptance item | Where it is proven |
|---|---|
| Account login isolation (wrong password, no membership, disabled account, suspended restaurant, generic error, no session) | `admin-auth.live.test.ts › rejects wrong password, no membership, disabled account, and suspended restaurant with the generic error and no session` |
| Email/password login and tenant-scoped dashboard data | `admin-auth.live.test.ts › logs in with email + password at A and the dashboard lists only A orders` |
| Membership-gated admin action (cross-tenant session refused, no write) | `admin-auth.live.test.ts › rejects a session minted for A when it calls an admin action on B, changing no B row` |
| Per-restaurant logout | `admin-auth.live.test.ts › logs out only the current membership; a B session keeps working` |
| Account-wide password revocation, new password works at both | `admin-auth.live.test.ts › password change revokes both restaurants, and the new password works at both` |
| Tenant-keyed TOTP (A challenge rejected at B; B login single-step) | `admin-auth.live.test.ts › requires TOTP at A only, and rejects an A challenge on B` |
| Slug-prefixed unauthenticated redirect; `ADMIN_PASSWORD` is not a credential | `admin-auth.live.test.ts › redirects an unauthenticated /slug/admin/orders request to the slug-prefixed login, and ADMIN_PASSWORD logs nobody in` |
| Switcher lists only active memberships and re-scopes the token; failed switches leave the session unchanged; single-membership account has no switcher | `restaurant-switcher.live.test.ts` (all 3 tests) |
| Rider membership claims: pre-membership token can redeem but not act; A token refused at B; disconnect/logout bumps only that membership; identity and B survive | `rider-session-binding.live.test.ts` (all 3 tests) |
| Customer session binding: checkout mints a tenant-bound cookie; same cookie rejected at B; recovery returns only the path tenant's orders | `customer-session-binding.live.test.ts` (all 3 tests) |
| Platform/tenant audience separation; platform login and provisioning; account reuse; invalid input creates nothing; legacy setup retired | `platform-provisioning.live.test.ts` (all 6 tests) |
| Webhook path isolation: valid capture at A, wrong secret 400, B order at A path 400, unknown order inert, same event id once per tenant + redelivery ignored | `webhook-path-isolation.live.test.ts` (all 5 tests) |
| Sealed payment secrets: A row holds `v1.` envelopes with no plaintext; B stays unconfigured; independent keys; tampered/cross-tenant/missing-key fail closed as `unreadable` | `tenancy/payment-secrets-isolation.live.test.ts` (all 4 tests) |
| Per-tenant sweeps: A's stuck order auto-completes while B's is untouched; A's stale return force-closes while B's is untouched; zero-tenant overloads are gone; the rider cap counts per restaurant | `src/tests/unit/migrations/bootstrapReplay.test.ts` (S4-09 block, run by `npm run test:db`) and `src/tests/unit/migrations/m7RpcTenantization.test.ts`; cron/return callers in `src/tests/unit/api/cron/complete-stuck-orders.test.ts` and `src/tests/unit/actions/returnSweep.test.ts` |

The legacy `payments/payment-settings-live.test.ts` keeps its deployment-tenant
assumption (`NEXT_PUBLIC_RESTO_ID`); it is an operator test for a configured
deployment, not part of the two-tenant slice run. The new
`payment-secrets-isolation.live.test.ts` supplies the two-tenant S4 evidence.

## E2E (acceptance criterion 2) — MANUAL browser run, code landed

The Playwright browser run is not part of `scripts/ci/verify.sh`; the `smoke`
job is gated by `vars.E2E_ENABLED` and needs Chrome plus the dev servers. The
following is in the tree and the specs pass lint/compilation:

- **Email + password login.** `src/tests/e2e/owner-rider-smoke.spec.ts` and
  `admin-totp.spec.ts` navigate to `/<slug>/admin/login` and fill both
  `input[name="email"]` and `input[name="password"]`. No spec posts the retired
  `ADMIN_PASSWORD` as the only credential.
- **Seeded identities.** `src/tests/e2e/global-setup.ts` now calls
  `ensureE2EOwner` and `ensureE2EPlatformAdmin` from `e2eMenuSeed.ts`: an active
  owner account + membership on the deployment tenant and a `platform_admins`
  row. Tokens are minted from the account/membership epochs (`authTokens.ts`),
  never the retired global `admin_session_state`.
- **Account-bound cookie.** Every fixture that injects an admin session uses the
  host-only `__Host-admin_session` cookie (`authTokens.adminSessionCookie`).
- **Platform login-and-provision smoke.**
  `src/tests/e2e/platform-provisioning.smoke.spec.ts` (added to
  `playwright.smoke.config.ts`) signs a platform operator in at
  `/platform/login`, provisions a tenant + owner through the form, asserts the
  restaurant/membership DB payload, then signs the provisioned owner in at
  `/<slug>/admin/login`.
- **E2E bypass still resolves the tenant.** CI-proven by
  `src/tests/unit/lib/proxy-tenant.test.ts › skips auth but still rewrites the
  slug on the E2E bypass` (asserts the rewrite and the proxy-set
  `x-go4bite-tenant` header) and `› passes apex admin paths through on the E2E
  bypass`.

Manual command for the browser pass (operator with the E2E project
configured):

```bash
npm run test:e2e:install
npm run test:e2e:smoke
```

## Deferred S3 recheck (#81)

The S4 sign-off does not close the S3 real-phone obligation. Still outstanding:

- A real handset pass for wrong/expired/replayed/resent WhatsApp codes, a
  new-device recovery, and the cancel confirmation from the recovered session.
- The staging-log scan.
- Real WhatsApp delivery needs `WHATSAPP_PHONE_NUMBER_ID`,
  `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_OTP_TEMPLATE_NAME`, and
  `WHATSAPP_OTP_TEMPLATE_LANG`.

Reopen or comment on #81 when those credentials are available. The mock sender
config lives only in the git-ignored `.env.local` and must be removed when real
credentials arrive.

## Skipped tests

- Live suites skip only when no database is configured. On a configured database
  a skip is a failure of this verification, not a pass.
- No Playwright spec was executed by this agent run; the E2E row above is
  MANUAL. The E2E bypass assertion is a normal CI unit test and did run.
