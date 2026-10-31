# Owner POS Settings — Tabbed View Restructure (Information / Payments / Password)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restructure `/admin/settings` from two stacked cards into a page with a header row of three buttons — **Information**, **Payment setup**, **Change Password** — each revealing only its own card. Add the Information form (business/tax fields) purely as owner-kept data.

**Architecture:** The page becomes a server component that reads `?tab=` and renders exactly one of three existing/new client cards. A new `restaurant_profile` table (RLS on, zero policies → service-role only, mirroring `restaurant_payment_settings`) stores the Information fields. One new server action does get/save behind `verifyAdminSession()` + `getDeploymentTenantId()`.

**Tech Stack:** Next.js 16 App Router (Server Actions, `searchParams` as `Promise`) · Supabase Postgres (RLS) · React 19 · framer-motion 12 · lucide-react · Vitest 4 · Playwright 1.59

**Reference docs:** `docs/SETTINGS-ARCHITECTURE.md`, `docs/plans/2026-10-04-payment-settings-PLAN.md` (pattern source for table + action + test), `AGENTS.md` (template rules, verification tiers)

> **Code-writing note:** plan-only pass. No implementation code is reproduced here. Every task names exact files, exact strings, exact verification commands.

---

## 0. SCOPE GUARD — read this first (user instruction, 2026-10-04)

> "we wont make anyhting new feature, we jus refacting or resturing the view, even the info we will take is nto used anywhere"

**IN scope**
- Restructure the Settings **view** (header + 3 buttons + one visible card at a time).
- Add an Information form whose data is **written and read back only inside Settings**.
- Storage for that data (a table), because a settings form that forgets on reload is broken.

**OUT of scope — do NOT do any of this**
- Do not read `restaurant_profile` from checkout, menu, orders, reports, bills, invoices, license, onboarding, or the customer site.
- Do not display GSTIN/FSSAI/ISO/address/email anywhere except the Information card.
- Do not change `PaymentsSettingsForm` behaviour, `ChangePasswordForm` behaviour, or the Razorpay pipeline.
- Do not touch `config/restaurant.ts`, `src/lib/validation.ts`, `src/lib/pricing.ts`, `restaurant_settings`, `app_settings`.
- Do not add PAN (explicitly removed), do not add a second payment gateway.
- Do not modify `.planning/`, do not run destructive SQL.

**Enforcement:** Verification gate **A6** greps for consumers of `restaurant_profile` and fails the build if any exist outside the two allowed files. Gate **D2** diffs file scope.

---

## 1. Current State

| File | Status | Purpose |
|------|--------|---------|
| `src/app/admin/settings/page.tsx` | EXISTS (28 lines) | Auth gate + `<h1>Settings</h1>` + stacks `<ChangePasswordForm />` then `<PaymentsSettingsForm />`. No tabs. |
| `src/components/admin/ChangePasswordForm.tsx` | EXISTS (108 lines) | `'use client'`; current/new/confirm → `changePassword()`. **Untouched by this plan.** |
| `src/components/admin/PaymentsSettingsForm.tsx` | EXISTS (242 lines) | `'use client'`; Razorpay key paste + status. **Untouched by this plan.** |
| `src/app/actions/paymentSettingsActions.ts` | EXISTS (225 lines) | Pattern source: auth gate → `getDeploymentTenantId()` → upsert → `revalidatePath`. |
| `src/tests/unit/actions/paymentSettingsActions.test.ts` | EXISTS | Pattern source for the mock skeleton (lines 1–56). |
| `supabase/migrations/20261004010000_restaurant_payment_settings.sql` | EXISTS | Pattern source for table + RLS shape. |
| `src/app/admin/settings/…` e2e coverage | ABSENT | No spec visits `/admin/settings`. |
| `supabase/migrations/20261004020000_restaurant_profile.sql` | NEW | This plan. |
| `src/app/actions/restaurantProfileActions.ts` | NEW | This plan. |
| `src/components/admin/RestaurantInfoForm.tsx` | NEW | This plan. |
| `src/tests/unit/actions/restaurantProfileActions.test.ts` | NEW | This plan. |

**Facts established during research (do not re-litigate):**
1. `public.restaurants` is world-readable — `20260909000000_consolidated_rls_lockdown.sql:141` creates `CREATE POLICY "Public can read restaurants" … FOR SELECT USING (true)`, repeated at `20260918000000_license_table.sql:11`. Putting GSTIN/email there would leak them to the anon key. Hence a separate table.
2. `restaurant_payment_settings` is the proven private-table shape: UUID PK → `restaurants(id) ON DELETE CASCADE`, `ENABLE ROW LEVEL SECURITY`, **zero policies** → service-role only.
3. `getDeploymentTenantId()` lives at `src/lib/razorpayCredentials.ts:27` and throws `PaymentTenantError` when `NEXT_PUBLIC_RESTO_ID` is unset or has no `restaurants` row. It is payment-named but tenant-generic — reuse it, wrap in try/catch.
4. The in-repo `searchParams` convention is `src/app/admin/orders/page.tsx:11-18`: `searchParams: Promise<{ q?: string }>` + `const params = await searchParams`. Next version is `^16.3.3`.
5. Existing tab visuals to match: `src/components/admin/CancelledOrdersClient.tsx:97-141` (underline style) and the sidebar active pill at `src/app/admin/layout.tsx:400-416` (`bg-primary text-white shadow-xl shadow-primary/20`).
6. Icons confirmed present in installed `lucide-react`: `info.js`, `lock.js`, `credit-card.js`.
7. **`npm run lint` runs `eslint` only — it does NOT typecheck.** Type errors surface in `npm run build`. `tsconfig.json` excludes `src/tests`, `**/*.test.ts`, `**/*.spec.ts`, so test files are type-checked only by ESLint/vitest, not by `next build`.
8. `src/tests/unit/template-drift.test.ts` scans `src/`, `electron/`, `config/` for 4 forbidden literals (a phone number, `['Ga','ya'].join('')`, `['goo','drest-claude'].join('')`). New files must contain none.

---

## 2. Settled Design Decisions (do NOT re-open)

1. **This is a view restructure, not a feature.** No new consumer of the Information data anywhere.
2. **Three buttons = three cards, one visible.** Labels: `Information`, `Payment setup`, `Change Password`. Icons: `Info`, `CreditCard`, `Lock`.
3. **Buttons are `<Link>` elements writing `?tab=`**, not `useState`. Deep-linkable, back-button works, survives refresh, works before hydration. Acceptable values: `info | payments | password`; anything else (including absent) falls back to `info`.
4. **Storage = new table `restaurant_profile`**, RLS enabled with **zero policies** (service-role only). Never store these fields on `restaurants`, `restaurant_settings`, or `app_settings` — all three have `USING (true)` read policies.
5. **Field set (final):**

   | # | Column | Required? | Validation (server-side, authoritative) |
   |---|--------|-----------|------------------------------------------|
   | 1 | `name` | ★ required | trimmed, 2–120 chars |
   | 2 | `email` | ★ required | trimmed, `/^[^\s@]+@[^\s@]+\.[^\s@]+$/` |
   | 3 | `phone` | ★ required | strip spaces/`-`/`+91`/`0` prefix → exactly 10 digits |
   | 4 | `address` | ★ required | trimmed, 3–200 chars |
   | 5 | `city` | ★ required | trimmed, 2–80 chars |
   | 6 | `state` | ★ required | trimmed, 2–80 chars |
   | 7 | `pincode` | ★ required | exactly 6 digits |
   | 8 | `gstin` | ★ required | uppercase, `/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/` (15 chars) |
   | 9 | `fssai_license` | optional | empty allowed; if present exactly 14 digits |
   | 10 | `iso_license` | optional | empty allowed; free text ≤ 40 chars after trim |

   **PAN is deliberately absent.** ISO was added as optional per user. `updated_at TIMESTAMPTZ NOT NULL DEFAULT now()`.
6. **Write is a full-row upsert** on `restaurant_id` (no partial updates) — same as `savePaymentSettings`. Optional fields become `null` when cleared.
7. **Auth + tenancy:** every action calls `verifyAdminSession()` first, then `getDeploymentTenantId()`. No admin session → `{ success: false, error }` with **zero** DB calls.
8. **Missing-migration message** mirrors `paymentSettingsActions.ts:21` — when `error.message` contains `restaurant_profile` and (`does not exist` or `42P01`), return exactly:
   `Restaurant profile table missing — run \`npx supabase db push\` on this clone, then retry.`
9. **No secrets, no PII beyond business contact info.** The action returns plain profile fields only; nothing is masked because nothing here is a credential.
10. **Cards keep their existing internals.** `PaymentsSettingsForm` and `ChangePasswordForm` are imported unchanged. Only their container changes.

---

## 3. Tasks

### Task 1: Migration

**Files:**
- Create: `supabase/migrations/20261004020000_restaurant_profile.sql`

- [ ] **Step 1:** Write a restaurant-neutral migration (no names, no coordinates, no IDs — template rule) that:
  - Creates `public.restaurant_profile` with the 10 columns + `updated_at` from §2.5, `restaurant_id UUID PRIMARY KEY REFERENCES public.restaurants (id) ON DELETE CASCADE`.
  - `ALTER TABLE public.restaurant_profile ENABLE ROW LEVEL SECURITY;`
  - Creates **no policies** (comment it: "service-role only, mirrors restaurant_payment_settings").
  - Is idempotent (`CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS` only if you prefer ALTER-style; no `DROP`).
- [ ] **Step 2:** Confirm the filename sorts after `20261004010000_restaurant_payment_settings.sql`.

**Gate:** file exists, contains no forbidden literal (§1.8), no `DROP`/`DELETE`/`TRUNCATE`.

---

### Task 2: DB types

**Files:**
- Modify: `src/types/database.types.ts`

- [ ] **Step 1:** Add `restaurant_profile` to `public.Tables` with `Row`, `Insert`, `Update` shapes matching §2.5 (`restaurant_id` required on Row/Insert; optional columns nullable; `updated_at` present).
- [ ] **Step 2:** Mirror the existing `restaurant_payment_settings` entry's style exactly (same nesting, same `Relationships` array shape referencing `restaurants`).

**Gate:** `npx tsc --noEmit` clean (or `npm run build` clean — see §1.7).

---

### Task 3: Server action — red first (TDD)

**Files:**
- Create: `src/app/actions/restaurantProfileActions.ts`
- Create: `src/tests/unit/actions/restaurantProfileActions.test.ts`

- [ ] **Step 1: Write the test file** copying the mock skeleton verbatim from `paymentSettingsActions.test.ts:1-56` (`vi.hoisted` db/auth/creds mocks, `vi.mock` for `@/lib/supabaseAdmin`, `@/lib/auth`, `@/lib/razorpayCredentials`, `next/cache`, `next/headers`, `@/lib/rateLimit`, `@/lib/clientIp`, `@/lib/logger`).
- [ ] **Step 2: Test cases required (all must exist):**

  | Suite | Assertion |
  |---|---|
  | `auth gate` | With `verifyAdminSession` → `{success:false,error:'Unauthorized'}`, both `getRestaurantProfile()` and `saveRestaurantProfile(validPayload)` return that error and `db.from` is called **0 times**. |
  | `tenant resolution` | `getDeploymentTenantId` rejects → action returns `{success:false}` with an error mentioning `NEXT_PUBLIC_RESTO_ID` / `clone-config.sql`, and `db.from` is never called. |
  | `validation: name` | `name: ''` and `name: 'A'` rejected; error mentions the field; `db.from` not called. |
  | `validation: email` | `email: 'nope'` rejected; `db.from` not called. |
  | `validation: phone` | `phone: '12345'` rejected; `phone: '98765 43210'` accepted. |
  | `validation: pincode` | `pincode: '12345'` and `'1234567'` rejected; `'110001'` accepted. |
  | `validation: gstin` | `gstin: 'ABCDE1234F1Z5'` (14 chars) rejected; `gstin: '07ABCDE1234F1Z5'` accepted; lowercase input rejected or uppercased consistently (pick one, assert it). |
  | `validation: optional fields` | `fssai_license: ''` + `iso_license: ''` pass; `fssai_license: '123'` rejected; `iso_license` of 41 chars rejected. |
  | `save: upsert` | Valid payload → `db.from('restaurant_profile').upsert` called with `onConflict: 'restaurant_id'` and `restaurant_id === 'tenant-1'`; optional empties stored as `null`; returns `{success:true}`; `revalidatePath` called with `/admin/settings`. |
  | `save: missing table` | Upsert returns `error.message = 'relation "public.restaurant_profile" does not exist'` → action returns error matching `/supabase db push/`. |
  | `get: no row` | `.maybeSingle()` → `{data:null,error:null}` → `{success:true, data:{…10 empty-string fields}}` (never an error). |
  | `get: row returned` | Data maps through to the response unchanged. |
  | `get: missing table` | Select error mentioning the table → error matching `/supabase db push/`. |

- [ ] **Step 3: Run and watch it fail** (files don't exist yet).

Run: `npx vitest run src/tests/unit/actions/restaurantProfileActions.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 4: Implement `restaurantProfileActions.ts`** with exactly two exported functions, `'use server'`, signature style and `{ success, data?, error? }` return shape copied from `paymentSettingsActions.ts`. Validate **before** touching the DB (so every invalid-input test proves `db.from` was not called).
- [ ] **Step 5: Re-run.**

Run: `npx vitest run src/tests/unit/actions/restaurantProfileActions.test.ts`
Expected: PASS — every suite in Step 2 green.

---

### Task 4: Settings page restructure

**Files:**
- Modify: `src/app/admin/settings/page.tsx`

- [ ] **Step 1:** Keep the existing `export const dynamic = 'force-dynamic'` and the existing `verifyAdminSession()` gate + Access Denied block **unchanged**.
- [ ] **Step 2:** Add `searchParams` to the component props as `Promise<{ tab?: string }>` (mirror `src/app/admin/orders/page.tsx:11-15`), `await` it, and normalise: `['info','payments','password'].includes(raw) ? raw : 'info'`.
- [ ] **Step 3:** Replace the flat stack with:
  - Heading block (keep `<h1>` text `Settings` and the subtitle `Manage your owner account.` exactly — e2e/`route-audit` style checks look for headings).
  - A `<nav aria-label="Settings sections">` containing three `<Link>`s to `/admin/settings?tab=info|payments|password`, each with `aria-current={active ? 'page' : undefined}`, an icon, and the labels `Information`, `Payment setup`, `Change Password`.
  - Active pill classes: `bg-primary text-white shadow-xl shadow-primary/20` (identical family to `admin/layout.tsx:403`). Inactive: `bg-white border border-slate-200 text-slate-500 hover:text-slate-900`.
  - A separator, then exactly one of the three cards.
- [ ] **Step 4:** Do not add `useState` — tab state is derived from the URL only.

**Gate:** `/admin/settings` (no query) renders Information; `/admin/settings?tab=payments` renders the Razorpay card.

---

### Task 5: Information form

**Files:**
- Create: `src/components/admin/RestaurantInfoForm.tsx`

- [ ] **Step 1:** `'use client'` component following `PaymentsSettingsForm.tsx` structure: local state per field, `useEffect` load via `getRestaurantProfile()` with a `cancelled` flag, `loading` flag, `error` string, `submitting` flag, `useToast().push` on success.
- [ ] **Step 2:** Layout — `max-w-3xl` card, `rounded-2xl border border-slate-200 bg-white p-6`. Two columns at `md:` (single column below):
  - **Business details:** name ★, email ★, phone ★, address ★, city ★, state ★, pincode ★
  - **Tax & licences:** gstin ★, fssai_license, iso_license
- [ ] **Step 3:** Label style must match the existing forms — `block text-xs font-bold uppercase text-slate-500`, inputs `w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900`. Required fields carry a visible `★` in the label; optional ones carry the suffix `(optional)` in normal case (same trick as `PaymentsSettingsForm.tsx:200`).
- [ ] **Step 4:** Heading `Basic information` + one-line description stating the data is kept for the owner's records. Submit button label `Save information`, classes `w-full py-3 bg-store-accent text-white rounded-2xl font-black disabled:opacity-50` (identical to the two existing cards).
- [ ] **Step 5:** Render `error` in the same red alert block and `success` in the same green block as `ChangePasswordForm.tsx:51-60`. Optimistically clear nothing on failure; on success re-fetch status so a reload shows persisted values.
- [ ] **Step 6:** Client-side pre-checks may mirror the server rules, but the **server is authoritative** — a rejected save must surface `res.error` in the red block.

**Gate:** fill → Save → toast → hard reload → all values still present.

---

### Task 6: Apply migration + verify RLS

- [ ] **Step 1:** `npx supabase db push`
Expected: `20261004020000_restaurant_profile.sql` applied (or already in sync).
- [ ] **Step 2:** RLS proof — in SQL editor / psql:
  - `select relrowsecurity from pg_class where relname='restaurant_profile';` → `true`
  - `select count(*) from pg_policies where tablename='restaurant_profile';` → `0`
- [ ] **Step 3:** Anon denial — with the **anon** key: `select * from public.restaurant_profile;` → 0 rows or permission denied, **never data**.

---

### Task 7: Tier verification (lint → test → build)

- [ ] **Step 1:** `npm run lint` → exit 0, 0 errors, no new warnings in any file this plan touched.
- [ ] **Step 2:** `npm run test` → full suite green. Watch specifically `template-drift.test.ts` (new files scanned), `restaurantProfileActions.test.ts`, `paymentSettingsActions.test.ts`, `failure-path-sweep.test.ts`, `env-audit.test.ts`.
- [ ] **Step 3:** `npm run build` → exit 0. **This is the type gate** (§1.7 — `npm run lint` does not typecheck).
- [ ] **Step 4:** Any red → fix → re-run only that command → then re-run all three. Never proceed on red.

---

### Task 8: Manual QA (owner journey)

- [ ] **1. Default:** `/admin/settings` → three buttons visible under the heading; **Information** is active; Payments/Password cards are NOT in the DOM.
- [ ] **2. Switch:** click **Payment setup** → URL becomes `/admin/settings?tab=payments`, Razorpay card appears, Information card gone.
- [ ] **3. Deep link:** paste `/admin/settings?tab=password` in a fresh tab → Change Password card is active on first paint.
- [ ] **4. Bad param:** visit `/admin/settings?tab=banana` → falls back to Information, no crash, no 500.
- [ ] **5. Back button:** after 2→3, browser Back returns to the previous tab with its card.
- [ ] **6. Refresh:** refresh on `?tab=payments` → still on Payment setup.
- [ ] **7. Save + persist:** fill every Information field with valid values → Save → toast → **hard reload** → every value still in its input.
- [ ] **8. Partial optional:** clear FSSAI + ISO → Save → reload → both empty, required fields untouched.
- [ ] **9. Validation surfacing:** enter `gstin: 123` → Save → red alert with the GSTIN message; **no** toast; values not cleared.
- [ ] **10. Payments regression:** on Payment setup, save/clear Razorpay keys behaves exactly as before (status line updates, two-tap clear).
- [ ] **11. Password regression:** change password succeeds and shows `Password updated.`
- [ ] **12. Unauthenticated:** signed out → `/admin/settings` shows the Access Denied block, no tab UI.
- [ ] **13. Responsive:** at 375px the three buttons wrap without overflow; Information form collapses to one column; no horizontal scroll.
- [ ] **14. Visual:** active button matches the sidebar's active-nav colour treatment; card borders/radius match the two pre-existing cards.

---

### Task 9: Commits in reviewable slices

Order (each green after Task 7):

- [ ] **Slice 1 — schema:** migration + `src/types/database.types.ts` → `feat(db): restaurant_profile table (RLS, service-role only)`
- [ ] **Slice 2 — action + tests:** `restaurantProfileActions.ts` + its unit test → `feat(admin): restaurant profile get/save server action`
- [ ] **Slice 3 — view:** `src/app/admin/settings/page.tsx` + `RestaurantInfoForm.tsx` → `refactor(admin): tabbed Settings view with Information card`
- [ ] **Re-run** `npm run lint && npm run test && npm run build` after the last slice.

---

### Task 10: Docs (low, non-blocking)

- [ ] **Step 1:** `docs/SETTINGS-ARCHITECTURE.md` — append a **Tier 5. Owner-Private Business Identity** row: `restaurant_profile` table, service-role only, Settings UI read/write, **no other consumer**. One row + one rationale bullet; do not rewrite the existing 4 tiers.
- [ ] **Step 2:** Do **not** touch `.planning/`.

---

## Verification Criteria (Definition of Done)

The feature is DONE only when **every** criterion below is observed passing — a criterion with no captured output is NOT met. Cheap automated gates run first; anything red blocks the rest.

### A. Automated gates (machine-checkable)

| # | Criterion | Command | Pass condition |
|---|-----------|---------|----------------|
| A1 | Lint clean for this feature | `npm run lint` | Exit 0, **0 errors**; no warning attributable to `restaurantProfileActions.ts`, `RestaurantInfoForm.tsx`, `src/app/admin/settings/page.tsx`, `database.types.ts`. Pre-existing warnings elsewhere are out of scope. |
| A2 | New unit suite green | `npx vitest run src/tests/unit/actions/restaurantProfileActions.test.ts` | Exit 0, and the output shows **every** suite from Task 3 Step 2 present (auth gate, tenant resolution, 7 validation suites, save ×2, get ×3). Zero skipped. |
| A3 | Full unit suite green (no regression) | `npm run test` | Exit 0. Explicitly still green: `template-drift.test.ts`, `paymentSettingsActions.test.ts`, `razorpayCredentials.test.ts`, `failure-path-sweep.test.ts`, `env-audit.test.ts`. |
| A4 | Production build / type gate | `npm run build` | Exit 0. **Required because `npm run lint` does not typecheck** (§1.7). |
| A5 | Migration gate | `npx vitest run src/tests/unit/actions/restaurantProfileActions.test.ts` | The `save: missing table` and `get: missing table` tests assert `/supabase db push/` and pass. |
| A6 | **INFO DATA IS UNUSED — negative consumer gate** | `rg -l "restaurant_profile" src --glob '!**/restaurantProfileActions.ts' --glob '!**/restaurantProfileActions.test.ts' --glob '!**/database.types.ts'` | Returns **nothing**. Any other file importing/mentioning the table = FAIL (scope violation, per §0). |
| A7 | No forbidden brand literals in new files | `npx vitest run src/tests/unit/template-drift.test.ts` | Exit 0 — new migration, action, component and test scanned by the walk. |
| A8 | No destructive SQL | `rg -n "DROP TABLE\|TRUNCATE\|DELETE FROM" supabase/migrations/20261004020000_restaurant_profile.sql` | No matches. |
| A9 | Auth gate proven | Covered inside A2 — the `auth gate` suite asserts `db.from` call count `0`. | Passes; if the suite is absent, NOT met. |

### B. Database gates (post `npx supabase db push`)

| # | Criterion | How to check | Pass condition |
|---|-----------|--------------|----------------|
| B1 | Migration applied | `npx supabase db push` | Reports `20261004020000_restaurant_profile.sql` applied or in sync |
| B2 | RLS enabled, zero policies | `select relrowsecurity from pg_class where relname='restaurant_profile';` → `true` **and** `select count(*) from pg_policies where tablename='restaurant_profile';` → `0` | `true` + `0` |
| B3 | Anon cannot read | Anon key: `select * from public.restaurant_profile;` | 0 rows or permission denied — **never** any data |
| B4 | Anon cannot write | Anon key: `insert into public.restaurant_profile (restaurant_id) values (gen_random_uuid());` | Error (FK/permission) — row not created |
| B5 | Round-trip persists | Service-role: upsert one row → `select` → values match → delete it | Values match exactly; table left as found |
| B6 | Empty-table degrade | `getRestaurantProfile()` with table present but empty | `{success:true}` with empty-string defaults — **not** an error |

### C. Manual UI gates (Task 8 checklist is the source)

| # | Criterion | Pass condition |
|---|-----------|----------------|
| C1 | Three buttons under the Settings heading | `Information`, `Payment setup`, `Change Password` render with `Info`/`CreditCard`/`Lock` icons; exactly one card in the DOM at a time |
| C2 | Default tab | Bare `/admin/settings` shows Information |
| C3 | Deep link works | `?tab=payments` and `?tab=password` each open their card on first paint |
| C4 | Invalid tab falls back | `?tab=banana` → Information, no 500, no console error |
| C5 | Back button + refresh | Back restores prior tab; refresh keeps current tab |
| C6 | Information persists | Fill 10 fields → Save → **hard reload** → all 10 values still populated |
| C7 | Optional fields clear | FSSAI + ISO emptied → Save → reload → empty; required fields intact |
| C8 | Validation surfaces server-side | Bad GSTIN → red alert with the server message, no success toast, inputs not wiped |
| C9 | Payments unchanged | Razorpay save/clear/status behave exactly as before this change |
| C10 | Password unchanged | Password update still succeeds with `Password updated.` |
| C11 | Auth gate intact | Signed-out visit → Access Denied block, no tab UI |
| C12 | Responsive + visual | 375px no horizontal scroll; single-column Information; active pill matches sidebar active style |

### D. Delivery gates

| # | Criterion | Pass condition |
|---|-----------|----------------|
| D1 | Scope guard — existing cards untouched | `git diff --stat` shows **no** modification to `src/components/admin/PaymentsSettingsForm.tsx`, `src/components/admin/ChangePasswordForm.tsx`, `src/app/actions/paymentSettingsActions.ts` |
| D2 | Scope guard — file count | Diff touches only: migration (new), `database.types.ts`, `restaurantProfileActions.ts` (new), `RestaurantInfoForm.tsx` (new), `restaurantProfileActions.test.ts` (new), `src/app/admin/settings/page.tsx`, optionally `docs/SETTINGS-ARCHITECTURE.md`. Anything else = out of scope, revert it. |
| D3 | Template neutrality | New migration contains no restaurant name, coordinates, slug, or URL (AGENTS.md template rule) |
| D4 | Tier-3 re-run after last slice | `npm run lint && npm run test && npm run build` all pass on the final committed tree |
| D5 | Slices committed | 3 slices from Task 9 exist, each green |

**Rule for the /goal session:** order of operations is Task 1 → 2 → 3 (red/green) → 4 → 5 → 6 (`db push`) → 7 (A1–A5, A7–A9) → 8 (C1–C12) → A6 + D1–D3 → 9 (commits) → 10 (docs) → final **A1–A9, B1–B6, C1–C12, D1–D5**. If any gate fails, fix and re-run **that** gate plus A4 — never mark done on an unrun gate.

---

## Execution Handoff

**Plan saved to `docs/plans/2026-10-04-settings-tabs-PLAN.md`.** Plan-only pass — no feature code written; only this plan file was touched.

**Open item resolved:** GSTIN is **required** (★) — user confirmed FSSAI and PAN were the non-starred docs, removed PAN, added ISO as optional. If it later needs to be optional, that is a one-line change in `restaurantProfileActions.ts` plus its test.

**Build this in the `/goal` session.** Suggested order: Task 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10, then the full Verification Criteria A/B/C/D.

Execution options:

1. **Subagent-Driven (recommended)** — fresh subagent per task, review between tasks.
2. **Inline Execution** — run tasks in this session with checkpoints.

**Definition of done = the Verification Criteria section above, with captured command output for every gate.**
