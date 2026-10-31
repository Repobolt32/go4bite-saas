# Trial-Launch Ops Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tag the committed trial-launch batch, prove/rotate leaked keys, publish `go4bite.com` with wildcard subdomains, and record the owner-alert decision.

**Architecture:** Ops-first. Only Task 5 touches UI (copy only, no money path). Every task ends with a verification command whose output is the proof.

**Tech Stack:** git, GitHub CLI, Vercel CLI, Supabase dashboard, Razorpay dashboard, Hostinger DNS, PowerShell.

**Spec:** `docs/specs/2026-10-30-trial-launch-readiness-SPEC.md` (Workstreams B–E)

## Global Constraints

- Never probe or mutate a live deployment. Use localhost + throwaway Supabase + Razorpay **test** keys.
- A history rewrite (`git filter-repo`) is **destructive**: do not run it without explicit, unambiguous owner confirmation in the current session.
- Never print secret values to the terminal or commit them. Scans record commit hashes/paths only.
- Rotation invalidates all sessions; schedule it when the owner can re-login riders.
- Tag only after `git status --short` is empty.
- `.planning/` is reference-only; do not edit it.

## Verification Contract — how an agent decides DONE

A task is DONE only when every command in its **Real-world gate** block exits `0` and prints the literal expected value. A green build or a dashboard screenshot alone is not evidence.

**Evidence sources, in order of authority:**

| ID | Source | How |
|----|--------|-----|
| O1 | Git object truth | `git cat-file`, `git rev-list`, `git show <tag>:<path>`, `git status --porcelain` |
| O2 | Network truth | `curl.exe` status/headers/`Location`, `Resolve-DnsName` records |
| O3 | Provider truth | Vercel CLI/API output, Supabase/Razorpay/FCM console state after rotation |
| O4 | Consequence truth | the real app still boots and completes a COD delivery with the new keys |
| O5 | Absence truth | old session rejected, secret scan clean, no live value in history |

**Determinism rules:**

- Compare exact exit codes and literal strings. `Set-Content`/`Out-File` output must be UTF-8.
- Never print a secret value. Record only key names, timestamps, and HTTP status codes.
- Record every gate in `docs/plans/2026-10-30-trial-launch-ops-EVIDENCE.md` as `Task | Gate | command | observed | PASS|FAIL`; create it in Task 1 and include it in each ops commit.
- A blocked destructive step (history purge) is `BLOCKED`, never `PASS`. Do not mark VC-1.1 done while a positive leak is unresolved.
- A task whose proof depends on a later task is `COMMIT-ONLY` until that gate runs. The plan is not done while any COMMIT-ONLY remains.

**Substitutions — no unbound placeholders may survive into a gate run:**

| Placeholder | Resolve from |
|---|---|
| `<slug>` | the actual trial clone slug being operated on (list the resolved value in the evidence file) |
| `<staging-host>` | the deployment host for this clone (`vercel ls`, or the staging URL documented in `docs/DEPLOY-CHECKLIST.md`) |
| `<old-cookie-value>` | capture the pre-rotation `admin_session` / `rider_session` cookie value from a signed-in browser BEFORE rotating keys (Task 2 → Task 3 gap) |

A gate executed with a literal `<...>` in the command is not a run: substitute, record what was substituted, then execute.

---

### Task 1: Clean tree, bump version, tag `v0.2.0`

**Files:**
- Modify: `package.json:4`
- Modify: `package-lock.json` (via npm)
- Commit: `todo.md`, `docs/specs/2026-10-30-trial-launch-readiness-SPEC.md`, both plan files

**Interfaces:**
- Produces: annotated tag `v0.2.0` pointing at the commit that contains the tracker, spec, and plans.

**Real-world gate (TASK 1 is DONE only when these five literals match):**

- [ ] **O1a — annotated tag object, not a lightweight tag**

```powershell
git for-each-ref refs/tags/v0.2.0 --format='%(objecttype)'
```

Expected: exactly `tag`.

- [ ] **O1b — tag commit equals clean HEAD**

```powershell
git rev-parse v0.2.0^{commit}
git rev-parse HEAD
git status --porcelain
```

Expected: both hashes identical; `git status` prints no lines. `scripts/clone.mjs:33-45` copies the working tree, so any status line is FAIL.

- [ ] **O1c — the tag carries the version and the plan**

```powershell
git show v0.2.0:package.json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).version))"
(git ls-tree -r --name-only v0.2.0 | Select-String -SimpleMatch 'docs/specs/2026-10-30-trial-launch-readiness-SPEC.md').Count
(git ls-tree -r --name-only v0.2.0 | Select-String -SimpleMatch 'docs/plans/2026-10-30-rider-payout-slabs-PLAN.md').Count
```

Expected: `0.2.0`; `1`; `1`.

- [ ] **O1d — record** the four outputs in `docs/plans/2026-10-30-trial-launch-ops-EVIDENCE.md` and include it in the Task 1 commit.

- [ ] **Step 1: Prove the tree state**

Run:

```powershell
git status --short
git tag --list | Select-Object -Last 5
```

Expected: only `todo.md`, the new spec, and the two plan files are untracked/modified; the newest tag is `v0.1.0`. If any code file is modified, stop and commit or revert it first — `scripts/clone.mjs:33-45` copies the working tree.

- [ ] **Step 2: Bump the version**

Run:

```powershell
npm version 0.2.0 --no-git-tag-version
```

Expected: `package.json` and `package-lock.json` show `0.2.0`.

- [ ] **Step 3: Commit the tracker, spec, plans, and version**

```bash
git add todo.md package.json package-lock.json docs/specs/2026-10-30-trial-launch-readiness-SPEC.md docs/plans/2026-10-30-rider-payout-slabs-PLAN.md docs/plans/2026-10-30-trial-launch-ops-PLAN.md
git commit -m "docs: trial-launch readiness spec and plans; v0.2.0"
```

- [ ] **Step 4: Re-prove the tree is clean**

Run: `git status --short`
Expected: no output.

- [ ] **Step 5: Tag**

```bash
git tag -a v0.2.0 -m "Trial launch: rider payout slabs plan, ops readiness, payout config"
```

- [ ] **Step 6: Verify the tag points at HEAD and the tree is clean**

Run:

```powershell
git describe --tags --exact-match HEAD
git status --short
```

Expected: `v0.2.0`; no output from status.

- [ ] **Step 7: Confirm the clone precondition is satisfied**

`scripts/clone.mjs:33-45` copies the working tree, so an empty `git status --short` **is** the clone precondition; no clone run is needed at this gate. (A later clone run additionally requires `onboarding/<slug>.json` from `/setup`; `npm run clone -- <slug>` prints its own usage if the slug is missing. The AC-B4 fresh-clone assertion itself is proven when a clone run is available or recorded as `DEFERRED — clone not provisioned` at Task 6.)

---

### Task 2: VC-1.1 — read-only history evidence scan

**Files:** none (evidence only)

**Interfaces:**
- Produces: a recorded scan result (console or temp file) listing commits/paths that mention the implicated key names or private-key markers.

**Real-world gate (TASK 2 is DONE only with a clean classification; a positive leak makes it BLOCKED, not done):**

- [ ] **O2a — no sensitive path appears in history**

```powershell
(git log --all --oneline -- .env .env.local onboarding release | Measure-Object).Count
```

Expected: `0`.

- [ ] **O2b — the scan file contains zero sensitive-path hits**

```powershell
if (Test-Path "$env:TEMP\vc11-scan.txt") {
  ((Get-Content "$env:TEMP\vc11-scan.txt" | Select-String -Pattern ':(\.env|onboarding/|release/|\.next/)') | Measure-Object).Count
} else { 'NO-SCAN-FILE' }
```

Expected: `0`. `NO-SCAN-FILE` is FAIL (Step 1 did not run).

- [ ] **O2c — no live-looking value in the current tree**

```powershell
(git grep -n -E "(sk_live_|rzp_live_|service_role|eyJhbGciOi)" -- . ':!*.md' ':!package-lock.json' | Measure-Object).Count
```

Expected: `0`.

- [ ] **O2d — decide deterministically**

If O2a/O2b/O2c are all `0`: record `clean; rotation only` and continue to Task 3.
If any is non-zero: record `BLOCKED — positive leak at <path>` in the evidence file, stop, and ask the owner for explicit purge approval. Do **not** run `git filter-repo` and do not mark VC-1.1 done.

- [ ] **Step 1: Scan every commit for key names and private-key markers**

Run from the repo root (writes paths/hashes only, never values):

```powershell
$markers = 'SUPABASE_SECRET_KEY|SUPABASE_SERVICE_ROLE_KEY|JWT_SECRET|CRON_SECRET|RAZORPAY_KEY_SECRET|RAZORPAY_WEBHOOK_SECRET|CENTRAL_SUPABASE_SERVICE_ROLE_KEY|BEGIN RSA PRIVATE KEY|BEGIN PRIVATE KEY|"type": "service_account"'
git rev-list --all | ForEach-Object {
  $sha = $_
  git grep -l -E $markers $sha -- 2>$null
} | Sort-Object -Unique | Out-File -Encoding utf8 "$env:TEMP\vc11-scan.txt"
Get-Content "$env:TEMP\vc11-scan.txt"
```

Expected: `.env.example` and possibly docs/plans entries. Any `.env`, `onboarding/*.json`, `release/**`, or `.next/**` path is a **positive leak**.

- [ ] **Step 2: Check the two historical paths the audit named**

```powershell
git log --all --oneline -- .env .env.local onboarding release
```

Expected: empty. If non-empty, treat it as a positive leak.

- [ ] **Step 3: Check for literal value leaks in the current tree**

```powershell
git grep -n -E "(sk_live_|rzp_live_|service_role|eyJhbGciOi)" -- . ':!*.md' ':!package-lock.json'
```

Expected: no live-looking values. `rzp_test_`, `test-secret-key`, and placeholders are fine.

- [ ] **Step 4: Record the decision**

- If Steps 1–3 show **no live secret paths**: record "history clean; rotation only" in the commit message of Task 3 and skip the purge.
- If **any** positive leak appears: do **not** purge. Stop and ask the owner for explicit confirmation, then hand them the exact `git filter-repo --path <path> --invert-paths` command for the named paths.

- [ ] **Step 5: Commit the evidence note (no secret values)**

Append to the security section of `docs/DEPLOY-CHECKLIST.md`:

```markdown
### VC-1.1 evidence (2026-10-30)

- History scan for key names/private-key markers: <clean|positive; see paths below>
- Paths with markers: <list or "none">
- `.env` / `onboarding/` / `release/` history: <none|list>
- Live-value grep in the current tree: <clean|list>
```

```bash
git add docs/DEPLOY-CHECKLIST.md
git commit -m "docs(security): record VC-1.1 history scan"
```

---

### Task 3: VC-1.1 — rotate every implicated key

**Files:**
- Modify: `docs/DEPLOY-CHECKLIST.md` (dated rotation record)
- Ops: Supabase, Razorpay, Vercel project env, FCM service account

**Interfaces:**
- Consumes: Task 2's leak decision.
- Produces: new secrets in the runtime env; old JWT/session cookies rejected.

**Real-world gate (TASK 3 is DONE only when old sessions fail and the new-key money path passes):**

- [ ] **O3a — build carries no live secret**

```powershell
npm run build
npm run verify:build-secrets
$LASTEXITCODE
```

Expected: build exit `0`; scan output ends with `clean.`; `$LASTEXITCODE` = `0`. Any `Secret material found` line is FAIL.

- [ ] **O3b — old admin session is rejected**

```powershell
curl.exe -s -o NUL -w "%{http_code}" https://<staging-host>/admin -H "Cookie: admin_session=<old-cookie-value>"
```

Expected: `401`, or a `3xx` whose `Location` contains `/login`. A `200` on `/admin` is FAIL. Repeat with `rider_session` on `/rider/dashboard`; same rule.

(The app's session cookies are named `admin_session` and `rider_session` — verified against `src/tests/e2e/*.spec.ts` and `src/lib/auth.ts` consumers. A differently-named cookie proves nothing: the request would 401 even if the old token were still valid.)

- [ ] **O3c — new login works**

In a browser, sign in as admin and as a rider with the new credentials. Expected: `/admin/orders` renders the dashboard and `/rider/dashboard` renders `Terminal`; no `401` loop.

- [ ] **O3d — money path with the new keys**

Run payout-plan acceptance rows A4 and A10 — `npx playwright test src/tests/e2e/acceptance-payout.spec.ts -g "A4|A10"` — against `localhost:3000` started with the rotated env values copied from Vercel into `.env.local` (test Razorpay only; never live keys). Expected: a `2.5 km` accept stores the configured earning (not the customer fee), and a `5.0 km` delivery with stored earning `0` stores the recomputed amount; a `0`-earning order with no distance stays `out_for_delivery` with earning `0`. Record the cross-reference in both evidence files.

- [ ] **O3e — record** O3a/O3b statuses and the A2/A4 values in `docs/plans/2026-10-30-trial-launch-ops-EVIDENCE.md`.

- [ ] **Step 1: Generate replacements locally**

```powershell
function New-HexSecret {
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
}
Write-Output "JWT_SECRET=$(New-HexSecret)"
Write-Output "CRON_SECRET=$(New-HexSecret)"
```

Expected: two 64-char hex values. Do not paste them into chat or commit them.

- [ ] **Step 2: Rotate provider keys**

- **Supabase:** Project Settings → API → roll the service role / secret key; reset the DB password if `SUPABASE_DB_PASSWORD` was ever committed.
- **Razorpay (test mode):** Settings → API keys → regenerate key secret; Webhooks → regenerate webhook secret.
- **FCM:** create a new service-account key; delete the old one.
- **Vercel:** update `JWT_SECRET`, `CRON_SECRET`, `SUPABASE_SECRET_KEY`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, `FCM_PRIVATE_KEY`, `ADMIN_PASSWORD` in each clone project (Production + Preview).

- [ ] **Step 3: Redeploy and prove the app boots**

```powershell
npm run build
npm run verify:build-secrets
```

Expected: build PASS; secret scan reports 0 hits.

- [ ] **Step 4: Prove old sessions are dead**

```powershell
curl.exe -i https://<staging-host>/admin -H "Cookie: admin_session=<old-cookie-value>"
```

Expected: `401` or a redirect to login — never the admin dashboard. Repeat for `rider_session` against `/rider/dashboard`.

- [ ] **Step 5: Prove the money path still works with new keys**

Localhost + test Razorpay only: place a COD order, accept as rider, deliver. Expected: order reaches `delivered`, `rider_earning` matches the configured payout.

- [ ] **Step 6: Record and commit**

Append to `docs/DEPLOY-CHECKLIST.md`:

```markdown
### VC-1.1 rotation (2026-10-30)

- [x] Supabase service role / DB password rotated
- [x] Razorpay test key + webhook secret rotated
- [x] FCM service-account key rotated
- [x] JWT_SECRET / CRON_SECRET / ADMIN_PASSWORD replaced per clone
- [x] Old admin_session and rider_session cookies rejected
- [x] COD delivery smoke passed
```

```bash
git add docs/DEPLOY-CHECKLIST.md
git commit -m "docs(security): record VC-1.1 key rotation"
```

---

### Task 4: T-1 — publish `go4bite.com` and wildcard subdomains

**Files:**
- Modify: `docs/DEPLOY-CHECKLIST.md` (DNS section)
- Ops: Vercel project `go4bite-redirect`, Hostinger DNS, each clone's Vercel project

**Interfaces:**
- Consumes: `redirect-app/` (already present, resolver tested in
  `src/tests/unit/redirect/resolveRedirect.test.ts`).
- Produces: apex 302s to `<slug>.go4bite.com`; each clone serves HTTPS on its subdomain.

**Real-world gate (TASK 4 is DONE only when all five network literals match):**

- [ ] **O4a — wildcard DNS resolves**

```powershell
Resolve-DnsName test.go4bite.com -ErrorAction Stop | Select-Object -First 1 -ExpandProperty Name
```

Expected: `test.go4bite.com` (a record exists). `DNS name does not exist` is FAIL — the wildcard is missing.

- [ ] **O4b — apex redirect preserves path and query**

```powershell
curl.exe -s -o NUL -w "%{http_code}|%{redirect_url}" "https://go4bite.com/<slug>/track/abc123?phone=9999999999"
```

Expected: `302|https://<slug>.go4bite.com/track/abc123?phone=9999999999`.

- [ ] **O4c — the redirect is uncached**

```powershell
(curl.exe -sI "https://go4bite.com/<slug>/track/abc123?phone=9999999999" | Select-String -Pattern 'cache-control: no-store' -SimpleMatch:$false | Measure-Object).Count
```

Expected: `1` (case-insensitive header match; a missing header is FAIL).

- [ ] **O4d — reserved slug is not redirected**

```powershell
curl.exe -s -o NUL -w "%{http_code}" "https://go4bite.com/admin"
```

Expected: `404`.

- [ ] **O4e — the clone answers on its own subdomain with a valid cert**

```powershell
curl.exe -s -o NUL -w "%{http_code}" "https://<slug>.go4bite.com"
```

Expected: `200` (curl fails with a certificate error if TLS is invalid — that is FAIL).

- [ ] **O4f — record** O4a–O4e plus the DNS path (Vercel nameservers vs Hostinger records) in `docs/plans/2026-10-30-trial-launch-ops-EVIDENCE.md`.

- [ ] **Step 1: Deploy the redirect app**

```powershell
Set-Location redirect-app
npm install
npx vercel --prod
Set-Location ..
```

Expected: `go4bite-redirect` production URL. Set `RESTO_DEPLOYMENTS` only if a slug must point somewhere other than `https://<slug>.go4bite.com`; the resolver defaults to that origin.

- [ ] **Step 2: Attach the apex domain to the redirect project**

In Vercel → `go4bite-redirect` → Domains, add `go4bite.com` and `www.go4bite.com`.

Expected: Vercel shows the required DNS records.

- [ ] **Step 3: Point DNS at Vercel (choose one path)**

- **Path A (recommended):** Hostinger → Nameservers → `ns1.vercel-dns.com`, `ns2.vercel-dns.com`. This gives the apex and `*.go4bite.com` TLS.
- **Path B (keep Hostinger DNS):** add the apex `A`/`ALIAS` record Vercel shows; add `CNAME *.go4bite.com → cname.vercel-dns.com`; delegate `_acme-challenge` if Vercel asks.

- [ ] **Step 4: Attach each clone subdomain**

For every trial clone: Vercel → clone project → Domains → add `<slug>.go4bite.com`.

Expected: certificate status becomes `Valid`.

- [ ] **Step 5: Verify the redirect contract**

```powershell
curl.exe -sI "https://go4bite.com/<slug>/track/abc123?phone=9999999999"
curl.exe -sI "https://go4bite.com/admin"
curl.exe -sI "https://<slug>.go4bite.com"
```

Expected:
- First: `302` with `Location: https://<slug>.go4bite.com/track/abc123?phone=9999999999` and `Cache-Control: no-store`.
- Second: `404`.
- Third: `200` with a valid certificate.

- [ ] **Step 6: Record and commit the DNS decision**

Append to `docs/DEPLOY-CHECKLIST.md`:

```markdown
### Domain (2026-10-30)

- Redirect app: `go4bite-redirect` on Vercel (`redirect-app/`)
- Apex: `go4bite.com` + `www` → redirect project
- Subdomains: `<slug>.go4bite.com` added per clone project
- DNS path: <Vercel nameservers | Hostinger records>
- Verified: apex 302 + no-store, reserved slug 404, clone 200
```

```bash
git add docs/DEPLOY-CHECKLIST.md
git commit -m "docs(deploy): record go4bite.com wildcard setup"
```

---

### Task 5: T-3 — require Electron for trial owner alerts

**Files:**
- Modify: `src/components/admin/OrderSettingsForm.tsx:58-64`
- Modify: `docs/DEPLOY-CHECKLIST.md`
- Test: none (copy-only); run `npm run lint`

**Interfaces:**
- Produces: a written decision (Electron required for trials) and an in-app statement of the alert constraint.

**Real-world gate (TASK 5 is DONE only when the sentence renders in the real admin page):**

- [ ] **O5a — the exact constraint is visible**

Sign in as admin and open `/admin/settings?tab=orders`.

Expected visible, character-for-character: `Order alerts only fire while this dashboard is open or the Resto desktop app is running. Trials use the desktop app so the bell still rings with the tab closed.`

- [ ] **O5b — no false web-push promise**

On the same page, expected: no text claiming browser push/email alerts for the owner. Any such claim is FAIL.

- [ ] **O5c — record** the visible sentence and the checklist entry in `docs/plans/2026-10-30-trial-launch-ops-EVIDENCE.md`.

- [ ] **Step 1: Add the in-app statement**

In `src/components/admin/OrderSettingsForm.tsx`, after the existing `<p className="mt-1 text-sm text-slate-500">…</p>` description, insert:

```tsx
        <p className="mt-2 text-sm text-amber-700 bg-amber-50 border border-amber-100 p-3 rounded-xl">
          Order alerts only fire while this dashboard is open or the Resto desktop app is
          running. Trials use the desktop app so the bell still rings with the tab closed.
        </p>
```

- [ ] **Step 2: Record the decision**

Append to `docs/DEPLOY-CHECKLIST.md`:

```markdown
### Owner order alerts (2026-10-30)

- Decision: trials require the Resto desktop app (Electron) for order alerts.
- Browser-only admins must keep the dashboard tab open; the bell polls every 15 s.
- Web push / email for owners is deferred to a separate spec (rider push exists,
  owner push does not).
```

- [ ] **Step 3: Verify the copy and lint**

Run: `npm run lint`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/components/admin/OrderSettingsForm.tsx docs/DEPLOY-CHECKLIST.md
git commit -m "docs(alerts): require Electron for trial owner alerts"
```

---

### Task 6: Close the tracker and run the final gate

**Files:**
- Modify: `todo.md`

**Interfaces:**
- Consumes: Tasks 1–5 evidence.

**Real-world gate (TASK 6 is DONE only when the tracker matches the evidence file):**

- [ ] **O6a — every checked box has a PASS row**

For each item you check in `todo.md` (T-10, T-1, T-3, VC-1.1, P-7), the evidence file must contain a matching `PASS` row. A checked box without a PASS row is FAIL — uncheck it. AC-B4's fresh-clone row is proven by an actual `npm run clone` run recorded once a clone is provisioned (the clone's `git status` clean); with no `onboarding/<slug>.json` yet, record `DEFERRED — clone not provisioned` in the evidence file and leave that T-10 box open.

- [ ] **O6b — the tag state is explicit**

```powershell
git rev-list -n1 v0.2.0
git rev-parse HEAD
git status --porcelain
```

Expected: if the two hashes differ, record `HEAD ahead of v0.2.0 by N commits` and do **not** move the tag without owner approval; `git status` prints no lines.

- [ ] **O6c — the release gate is green**

```powershell
npm run lint
npm run verify:static
npm run test
npm run build
```

Expected: every exit code `0`. Record each one in the evidence file.

- [ ] **O6d — decide**

The ops plan is PASS only if every row in Tasks 1–5 is `PASS` (no `COMMIT-ONLY`, no `BLOCKED`) and O6a–O6c hold. Otherwise report the failing task/gate and do not claim trial-launch readiness.

- [ ] **Step 1: Update `todo.md` only for proven items**

- T-10: check the box; add "tagged `v0.2.0` on 2026-10-30".
- T-1: check the deployed/DNS boxes **only if** Task 4's three curl checks passed; leave the per-clone box open if more clones remain.
- T-3: replace the bullet with the Electron decision + pointer to the checklist.
- VC-1.1: check **only if** Task 3's rotation record is complete; otherwise keep it open with the scan note.
- P-7: if the payout plan is implemented, mark it done; if not yet, leave it open pointing at the plan.

- [ ] **Step 2: Run the release gate**

```powershell
npm run lint
npm run verify:static
npm run test
npm run build
```

Expected: all PASS.

- [ ] **Step 3: Commit and re-tag if the gate changed anything**

```bash
git add todo.md
git commit -m "chore(todo): close verified trial-launch readiness items"
```

If this commit changes the tree after `v0.2.0`, either leave the tag on the verified commit and push (`git push origin master --tags`) or move the tag only with explicit owner approval. Do not force-push.
