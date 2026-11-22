# Onboarding Tooling (Tasks 1–3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the three approved handoff tasks: permanent APK links via GitHub Releases, owner self-service password change, and a storefront-branded intake form with address/email fields and a generated admin password.

**Architecture:** (1) Extend the existing APK workflow with a rolling `apk-latest` GitHub Release so links never expire. (2) Persist the owner password as a bcrypt hash in a new RLS-locked `owner_credentials` table; `login` prefers the hash over the `ADMIN_PASSWORD` env var, and a new `/admin/settings` page exposes `changePassword`. (3) The `/setup` intake form drops its password field (server generates one, still written into `onboarding/<slug>.json` for `clone.mjs`), gains address + email, and is restyled with storefront design tokens.

**Tech Stack:** Next.js App Router Server Actions, Supabase (service role, migrations), bcryptjs, jose JWT cookies, Vitest v4, GitHub Actions (`gh` CLI for releases), Tailwind v4 design tokens (`--color-store-*`).

**⚠ Session budget (mandatory): do NOT execute all tasks in one session.** Split across **≥3 sessions — one task per session** — to keep the context window clean:
1. Session A → Task 1 (APK Releases) + its criteria, close.
2. Session B → Task 2 (admin password) + its criteria, close.
3. Session C → Task 3 (intake form) + its criteria, then the Final Tier 3 gate.

Each session reads this plan fresh, executes only its task, verifies (Tier 1), commits, and ends. Do not carry Task N+1 into a session that just finished Task N.

**Hard stop rule:** a session's goal objective must name exactly one task (e.g. "Execute Task 1 of docs/plans/2026-10-04-onboarding-tooling-PLAN.md"). Session is DONE when: that task's steps are committed, its Variation Criteria are checked, Tier 1 (lint + touched tests) is green. **STOP there — do not start the next task even if budget/time remains.** The next task belongs to the next session/goal.

**Source of truth:** this plan (the original handoff was retired in the 2026-10-25 docs audit; Task 4 `clones.md` is **dropped — user tracks clones in their own sheet**).

**Decisions locked with user:**
- T2: new additive migration + manual `npx supabase db push` (approved).
- T3: storefront-style branding — light `store-bg`, white card, terracotta `store-accent` CTA (approved).
- ⚠ `docs/clone-config.sql` still needs lat/lng manually — **flag it in the result card, do not re-add any lat/lng field anywhere.**

**Repo state at plan time:** branch `new`, clean except: dirty `scripts/clone.mjs` + 4 e2e specs (**never stage these**), untracked `.tavily/` (**never stage**), and one uncommitted change: `.github/workflows/build-apk.yml` (T1 draft, step 1 verifies it). Reskin leftovers already committed as `fabdf77`.

**Verification tiers:** Tier 1 after every task = `npm run lint` + touched vitest files. Tier 3 at the end = `npm run lint && npm run test && npm run build`. Vitest v4 has no `--workers` flag. PowerShell capture: `cmd 2>&1 | Out-File log.txt`.

---

### Task 1: APK → GitHub Releases (rolling `apk-latest` release)

The workflow currently uploads artifacts with `retention-days: 7` (`.github/workflows/build-apk.yml:67-71,93-97`) — links die in a week. A rolling release gives permanent links. Repo is **private** (`Repobolt32/go4bite-new`), so links work for authenticated clone owners (intended use), not anonymous visitors.

**Files:**
- Modify: `.github/workflows/build-apk.yml` (already edited in working tree — verify, don't redo)

- [ ] **Step 1: Verify the existing uncommitted edit**

Run:
```powershell
git diff .github/workflows/build-apk.yml
```
Expected: two hunks — (a) workflow-level
```yaml
permissions:
  contents: write
```
after the `workflow_dispatch:` trigger, (b) a final step `Publish APKs to rolling GitHub Release` that runs `gh release create/upload apk-latest --clobber` guarded by file-existence checks, with `GH_TOKEN: ${{ github.token }}` and `SIGNED_RELEASE_PATH: ${{ steps.sign_app.outputs.signedReleaseFile }}`. If missing, add exactly that.

- [ ] **Step 2: Validate YAML parses**

Run:
```powershell
node -e "require('js-yaml').load(require('fs').readFileSync('.github/workflows/build-apk.yml','utf8')); console.log('YAML OK')"
```
Expected: `YAML OK` (js-yaml is present in node_modules).

- [ ] **Step 3: Commit**

```powershell
git add .github/workflows/build-apk.yml
git commit -m "ci(apk): publish build to rolling apk-latest GitHub Release"
```
Never stage: `scripts/clone.mjs`, `src/tests/e2e/*`, `.tavily/`. No `git add -A`.

**Note:** workflow triggers on push to `main` only — release appears after this branch merges, or via manual `workflow_dispatch`.

---

### Task 2: Owner changes own password

`authActions.ts` only has `login`/`logout`; `ADMIN_PASSWORD` is env-only, so the owner can never rotate it. Design: bcrypt hash in a new RLS-locked single-row table; `login` and `changePassword` both resolve "override hash first, env second".

**Files:**
- Create: `supabase/migrations/20261004000000_owner_credentials.sql`
- Modify: `src/app/actions/authActions.ts`
- Create: `src/app/admin/settings/page.tsx`
- Create: `src/components/admin/ChangePasswordForm.tsx`
- Modify: `src/app/admin/layout.tsx:339` (nav item) + `:9-25` (icon import)
- Test: `src/tests/unit/actions/authActions.test.ts` (extend)
- Test: `src/tests/unit/components/ChangePasswordForm.test.tsx` (new)

- [ ] **Step 1: Write the migration**

Create `supabase/migrations/20261004000000_owner_credentials.sql`:
```sql
-- 2026-10-04 onboarding tooling, task 2: owner self-service password change.
-- Single row (id = 'owner') holding a bcrypt hash of the admin login password.
-- RLS enabled with NO policies: anon/authenticated get zero row access;
-- service_role (supabaseAdmin) bypasses RLS. Restaurant-neutral on purpose.
CREATE TABLE IF NOT EXISTS public.owner_credentials (
  id TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.owner_credentials ENABLE ROW LEVEL SECURITY;
```
Non-destructive (additive only). **Manual step after merge: `npx supabase db push`** — until then `login` silently falls back to the env password and `changePassword` returns an actionable error.

- [ ] **Step 2: Write the failing tests**

Extend `src/tests/unit/actions/authActions.test.ts`. Add after the existing mocks (file already mocks `@/lib/license`, `@/lib/rateLimit`, `jose`, `next/headers`):

```ts
import bcrypt from 'bcryptjs';

const supabaseMocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockMaybeSingle: vi.fn(),
  mockUpsert: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: (...args: unknown[]) => supabaseMocks.mockFrom(...args) },
}));

const authMocks = vi.hoisted(() => ({ mockVerifyAdminSession: vi.fn() }));

vi.mock('@/lib/auth', () => ({
  verifyAdminSession: authMocks.mockVerifyAdminSession,
}));

import { login, logout, changePassword } from '@/app/actions/authActions';
```
Remove the old `import { login, logout } from '@/app/actions/authActions';` line (replaced above).

In `beforeEach`, after `mockHeadersGet = vi.fn();` add default chain (no override row → env fallback keeps every existing test green):
```ts
supabaseMocks.mockFrom.mockReturnValue({
  select: supabaseMocks.mockSelect,
  upsert: supabaseMocks.mockUpsert,
});
supabaseMocks.mockSelect.mockReturnValue({ eq: supabaseMocks.mockEq });
supabaseMocks.mockEq.mockReturnValue({ maybeSingle: supabaseMocks.mockMaybeSingle });
supabaseMocks.mockMaybeSingle.mockResolvedValue({ data: null, error: null });
supabaseMocks.mockUpsert.mockResolvedValue({ error: null });
authMocks.mockVerifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
```

Append two describes:
```ts
describe('login with owner password override', () => {
  it('rejects the env password once an override hash exists', async () => {
    mockHeadersGet.mockReturnValue('127.0.0.1');
    supabaseMocks.mockMaybeSingle.mockResolvedValue({
      data: { password_hash: bcrypt.hashSync('rotated-password', 4) },
      error: null,
    });
    const result = await login(ACTUAL_PASSWORD);
    expect(result.success).toBe(false);
    expect(result.error).toBe('Invalid password');
  });

  it('accepts the rotated password', async () => {
    mockHeadersGet.mockReturnValue('127.0.0.1');
    supabaseMocks.mockMaybeSingle.mockResolvedValue({
      data: { password_hash: bcrypt.hashSync('rotated-password', 4) },
      error: null,
    });
    const result = await login('rotated-password');
    expect(result.success).toBe(true);
    expect(mockSet).toHaveBeenCalledOnce();
  });
});

describe('changePassword', () => {
  beforeEach(() => {
    mockHeadersGet.mockReturnValue('127.0.0.1');
  });

  it('rejects without an admin session', async () => {
    authMocks.mockVerifyAdminSession.mockResolvedValue({ success: false, error: 'Unauthorized' });
    const result = await changePassword('whatever-123', 'brand-new-pass-123');
    expect(result.success).toBe(false);
    expect(result.error).toBe('Unauthorized');
    expect(supabaseMocks.mockUpsert).not.toHaveBeenCalled();
  });

  it('rejects a wrong current password', async () => {
    const result = await changePassword('wrong-current', 'brand-new-pass-123');
    expect(result.success).toBe(false);
    expect(result.error).toBe('Current password is incorrect');
    expect(supabaseMocks.mockUpsert).not.toHaveBeenCalled();
  });

  it('rejects a new password shorter than 8 characters', async () => {
    const result = await changePassword(ACTUAL_PASSWORD, 'short');
    expect(result.success).toBe(false);
    expect(result.error).toContain('at least 8 characters');
    expect(supabaseMocks.mockUpsert).not.toHaveBeenCalled();
  });

  it('persists a bcrypt hash on success', async () => {
    const result = await changePassword(ACTUAL_PASSWORD, 'brand-new-pass-123');
    expect(result.success).toBe(true);
    expect(supabaseMocks.mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'owner', password_hash: expect.stringMatching(/^\$2/) })
    );
  });
});
```

- [ ] **Step 3: Run tests to verify they fail**

```powershell
npx vitest run src/tests/unit/actions/authActions.test.ts 2>&1 | Out-File log.txt; Get-Content log.txt -Tail 20
```
Expected: FAIL — `changePassword` is not exported (import error) / precedence tests fail.

- [ ] **Step 4: Implement in `src/app/actions/authActions.ts`**

Add imports:
```ts
import bcrypt from 'bcryptjs';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession } from '@/lib/auth';
```

Replace `getAuthConfig` (keep the existing per-request-read comment block above it):
```ts
function getAuthConfig(): { jwtSecret: Uint8Array; adminPassword: string | null } | null {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) return null;
  return {
    jwtSecret: new TextEncoder().encode(jwtSecret),
    adminPassword: process.env.ADMIN_PASSWORD ?? null,
  };
}
```

Add helpers after `timingSafePasswordCompare`:
```ts
/**
 * Persisted owner hash (post-changePassword) takes precedence over the env
 * ADMIN_PASSWORD so a rotated password actually retires the old one.
 * Returns null when no verifier exists (config error upstream).
 */
async function verifyOwnerPassword(
  password: string,
  envPassword: string | null
): Promise<boolean | null> {
  const hash = await getOwnerPasswordHash();
  if (hash) return bcrypt.compare(password, hash);
  if (envPassword) return timingSafePasswordCompare(password, envPassword);
  return null;
}

async function getOwnerPasswordHash(): Promise<string | null> {
  try {
    const { data, error } = await supabaseAdmin
      .from('owner_credentials')
      .select('password_hash')
      .eq('id', 'owner')
      .maybeSingle();
    // Table missing until `npx supabase db push` -> fall back to env password.
    if (error) return null;
    return data?.password_hash ?? null;
  } catch {
    return null;
  }
}
```

In `login`, replace the block from `if (!timingSafePasswordCompare(...))` with:
```ts
    const passwordOk = await verifyOwnerPassword(password, config.adminPassword);
    if (passwordOk === null) {
      logger.error('[login] Refusing login: no password verifier configured');
      return { success: false, error: 'Server configuration error' };
    }
    if (!passwordOk) {
      return { success: false, error: 'Invalid password' };
    }
```
(Also update the early `!config` logger message to `JWT_SECRET is not configured`; everything downstream — license check, JWT, cookie — stays untouched.)

Append `changePassword` at end of file:
```ts
export async function changePassword(currentPassword: string, newPassword: string) {
  try {
    const auth = await verifyAdminSession();
    if (!auth.success) return { success: false, error: auth.error ?? 'Unauthorized' };

    const clientHeaders = await headers();
    const ip = getClientIp(clientHeaders);
    const limitResult = rateLimit(`change_pw_${ip}`, 5);
    if (!limitResult.allowed) {
      return { success: false, error: 'Too many attempts. Please try again in 1 minute.' };
    }

    if (typeof currentPassword !== 'string' || currentPassword.length === 0) {
      return { success: false, error: 'Current password is required' };
    }
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      return { success: false, error: 'New password must be at least 8 characters' };
    }

    const config = getAuthConfig();
    const currentOk = await verifyOwnerPassword(currentPassword, config?.adminPassword ?? null);
    if (currentOk === null) {
      return { success: false, error: 'Server configuration error' };
    }
    if (!currentOk) {
      return { success: false, error: 'Current password is incorrect' };
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    const { error } = await supabaseAdmin
      .from('owner_credentials')
      .upsert({ id: 'owner', password_hash: hashed, updated_at: new Date().toISOString() });
    if (error) {
      logger.error('[changePassword] Failed to persist hash:', error);
      return {
        success: false,
        error: 'Failed to save password — if this clone has not run `npx supabase db push`, run it first.',
      };
    }

    logger.log('[changePassword] owner password rotated');
    return { success: true };
  } catch (err) {
    logger.error('[changePassword] Unexpected error:', err);
    return { success: false, error: 'Server configuration error' };
  }
}
```
Known limitation (document, don't fix): existing admin JWTs stay valid until their 24h expiry — admins have no `token_version` epoch.

- [ ] **Step 5: Run tests to verify they pass**

```powershell
npx vitest run src/tests/unit/actions/authActions.test.ts 2>&1 | Out-File log.txt; Get-Content log.txt -Tail 20
```
Expected: all pass (existing + new). If the "ADMIN_PASSWORD not set" config test fails, the `passwordOk === null` branch is misplaced — check it runs before the invalid-password branch.

- [ ] **Step 6: Settings page**

Create `src/app/admin/settings/page.tsx`:
```tsx
import { verifyAdminSession } from '@/lib/auth';
import ChangePasswordForm from '@/components/admin/ChangePasswordForm';

export const dynamic = 'force-dynamic';

export default async function AdminSettingsPage() {
  const auth = await verifyAdminSession();
  if (!auth.success) {
    return (
      <div className="p-8 bg-red-50 text-red-500 rounded-2xl border border-red-100">
        <h2 className="font-bold mb-2">Access Denied</h2>
        <p>You must be logged in as an admin to view this page.</p>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-black tracking-tight text-slate-900">Settings</h1>
        <p className="text-slate-500 font-medium tracking-wide">Manage your owner account.</p>
      </div>
      <ChangePasswordForm />
    </div>
  );
}
```
(Pattern copied from `src/app/admin/offers/page.tsx:7-16`.)

- [ ] **Step 7: Change-password form component**

Create `src/components/admin/ChangePasswordForm.tsx`:
```tsx
'use client';

import { useState } from 'react';
import { changePassword } from '@/app/actions/authActions';

export default function ChangePasswordForm() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setDone(false);
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match');
      return;
    }
    setSubmitting(true);
    try {
      const res = await changePassword(currentPassword, newPassword);
      if (res.success) {
        setDone(true);
        setCurrentPassword('');
        setNewPassword('');
        setConfirmPassword('');
      } else {
        setError(res.error ?? 'Failed to change password');
      }
    } catch {
      setError('Failed to change password');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="max-w-lg space-y-4 bg-white p-6 rounded-2xl border border-slate-200">
      <h2 className="text-xl font-black tracking-tight text-slate-900">Change password</h2>
      <p className="text-sm text-slate-500">
        Applies to the owner login. Already-open sessions stay valid until they expire.
      </p>

      {error && (
        <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="text-sm text-green-700 bg-green-50 border border-green-100 p-3 rounded-xl">
          Password updated.
        </p>
      )}

      <label className="block text-xs font-bold uppercase text-slate-500">
        Current password
        <input
          aria-label="Current password"
          type="password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          autoComplete="current-password"
          required
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </label>
      <label className="block text-xs font-bold uppercase text-slate-500">
        New password
        <input
          aria-label="New password"
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          autoComplete="new-password"
          required
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </label>
      <label className="block text-xs font-bold uppercase text-slate-500">
        Confirm new password
        <input
          aria-label="Confirm new password"
          type="password"
          value={confirmPassword}
          onChange={(e) => setConfirmPassword(e.target.value)}
          autoComplete="new-password"
          required
          className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
        />
      </label>

      <button
        type="submit"
        disabled={submitting}
        className="w-full py-3 bg-store-accent text-white rounded-2xl font-black disabled:opacity-50"
      >
        {submitting ? 'Saving…' : 'Update password'}
      </button>
    </form>
  );
}
```

- [ ] **Step 8: Sidebar nav item**

In `src/app/admin/layout.tsx`: add `Settings` to the `lucide-react` import list (line ~9-25), and after the `My Plan` entry (line ~339):
```tsx
    { name: 'Settings', icon: Settings, href: '/admin/settings' },
```

- [ ] **Step 9: Component test**

Create `src/tests/unit/components/ChangePasswordForm.test.tsx`:
```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const mockChangePassword = vi.fn();
vi.mock('@/app/actions/authActions', () => ({
  changePassword: (...args: unknown[]) => mockChangePassword(...args),
}));

import ChangePasswordForm from '@/components/admin/ChangePasswordForm';

function fill(current: string, next: string, confirm: string) {
  fireEvent.change(screen.getByLabelText(/current password/i), { target: { value: current } });
  fireEvent.change(screen.getByLabelText(/^new password$/i), { target: { value: next } });
  fireEvent.change(screen.getByLabelText(/confirm new password/i), { target: { value: confirm } });
}

describe('ChangePasswordForm', () => {
  beforeEach(() => vi.clearAllMocks());

  it('blocks submit when confirm does not match', async () => {
    render(<ChangePasswordForm />);
    fill('old-password-1', 'brand-new-pass-123', 'different-pass-123');
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/do not match/i);
    expect(mockChangePassword).not.toHaveBeenCalled();
  });

  it('blocks submit when new password is shorter than 8', async () => {
    render(<ChangePasswordForm />);
    fill('old-password-1', 'short', 'short');
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/at least 8 characters/i);
    expect(mockChangePassword).not.toHaveBeenCalled();
  });

  it('shows success after the action resolves', async () => {
    mockChangePassword.mockResolvedValue({ success: true });
    render(<ChangePasswordForm />);
    fill('old-password-1', 'brand-new-pass-123', 'brand-new-pass-123');
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/password updated/i));
    expect(mockChangePassword).toHaveBeenCalledWith('old-password-1', 'brand-new-pass-123');
  });

  it('surfaces the action error', async () => {
    mockChangePassword.mockResolvedValue({ success: false, error: 'Current password is incorrect' });
    render(<ChangePasswordForm />);
    fill('wrong-password-1', 'brand-new-pass-123', 'brand-new-pass-123');
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/current password is incorrect/i);
  });
});
```

- [ ] **Step 10: Verify + commit**

```powershell
npx vitest run src/tests/unit/actions/authActions.test.ts src/tests/unit/components/ChangePasswordForm.test.tsx 2>&1 | Out-File log.txt; Get-Content log.txt -Tail 15
npm run lint
```
Expected: tests pass, lint clean.
```powershell
git add supabase/migrations/20261004000000_owner_credentials.sql src/app/actions/authActions.ts src/app/admin/settings/page.tsx src/components/admin/ChangePasswordForm.tsx src/app/admin/layout.tsx src/tests/unit/actions/authActions.test.ts src/tests/unit/components/ChangePasswordForm.test.tsx
git commit -m "feat(admin): owner can rotate own password via settings page"
```

---

### Task 3: Storefront-branded intake form (address/email, generated password)

**Files:**
- Modify: `src/types/onboarding.ts`
- Modify: `src/app/actions/onboardingActions.ts`
- Modify: `src/components/setup/OnboardingForm.tsx`
- Modify: `src/app/setup/page.tsx`
- Test: `src/tests/unit/types/onboarding.test.ts`
- Test: `src/tests/unit/actions/onboardingActions.test.ts`
- Test: `src/tests/unit/components/OnboardingForm.test.tsx`

- [ ] **Step 1: Failing tests first — types**

In `src/tests/unit/types/onboarding.test.ts`: add to the `valid` fixture:
```ts
  address: '12 MG Road, Pune', email: 'owner@spicegarden.in',
```
Replace the `rejects short admin password` case with:
```ts
  it('accepts payloads without adminPassword (server generates it)', () => {
    const { adminPassword: _omitted, ...rest } = valid;
    expect(validateOnboardingInput(rest)).toEqual([]);
  });
  it('still rejects adminPassword when provided but short', () =>
    expect(validateOnboardingInput({ ...valid, adminPassword: 'short' })).toContain('adminPassword'));
  it('rejects missing address', () =>
    expect(validateOnboardingInput({ ...valid, address: '' })).toContain('address'));
  it('rejects bad email', () =>
    expect(validateOnboardingInput({ ...valid, email: 'not-an-email' })).toContain('email'));
```

- [ ] **Step 2: Failing tests — action generates password**

In `src/tests/unit/actions/onboardingActions.test.ts`: add `address: '12 MG Road, Pune', email: 'owner@spicegarden.in',` to the `input` fixture. Append inside `describe('provisionRestaurant')`:
```ts
  it('generates adminPassword when absent and writes it into the JSON payload', async () => {
    clientMocks.single.mockResolvedValue({ data: { id: 'cat-1' }, error: null } as never);
    const { adminPassword: _omitted, ...withoutPw } = input;
    const r = await provisionRestaurant(withoutPw, 'test-token');
    expect(r.success).toBe(true);
    expect(r.data?.adminPassword).toMatch(/^[A-Za-z0-9_-]{8,}$/);
    const json = fsMocks.writeFile.mock.calls[0]?.[1] as string;
    expect(json).toContain('"adminPassword"');
  });

  it('keeps a caller-supplied adminPassword', async () => {
    clientMocks.single.mockResolvedValue({ data: { id: 'cat-1' }, error: null } as never);
    const r = await provisionRestaurant(input, 'test-token');
    expect(r.success).toBe(true);
    expect(r.data?.adminPassword).toBe('correct-horse-battery');
  });
```

- [ ] **Step 3: Failing tests — form**

In `src/tests/unit/components/OnboardingForm.test.tsx` `fillMinimalForm()`: delete the `admin password` line, add:
```ts
  fireEvent.change(screen.getByLabelText(/address/i), { target: { value: '12 MG Road, Pune' } });
  fireEvent.change(screen.getByLabelText(/email/i), { target: { value: 'owner@spicegarden.in' } });
```
In the success test, the mocked action now returns the generated password — keep `adminPassword: 'generated-pass-1234'` in the mock data and assert `findByText(/generated-pass-1234/i)`.

- [ ] **Step 4: Run to confirm failures**

```powershell
npx vitest run src/tests/unit/types/onboarding.test.ts src/tests/unit/actions/onboardingActions.test.ts src/tests/unit/components/OnboardingForm.test.tsx 2>&1 | Out-File log.txt; Get-Content log.txt -Tail 20
```
Expected: FAIL across all three.

- [ ] **Step 5: Implement `src/types/onboarding.ts`**

In `OnboardingInput`: add `address: string;` and `email: string;` after `city`, and change `adminPassword: string;` → `adminPassword?: string;`.
Add validator:
```ts
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
```
In `validateOnboardingInput`, after the `city` check:
```ts
  if (!i.address || !i.address.trim()) errs.push('address');
  if (!i.email || !EMAIL_RE.test(i.email)) errs.push('email');
```
Replace the password check with:
```ts
  if (i.adminPassword !== undefined && i.adminPassword.length < 8) errs.push('adminPassword');
```

- [ ] **Step 6: Implement generation in `src/app/actions/onboardingActions.ts`**

Add import: `import { randomBytes } from 'node:crypto';`
After the `validateOnboardingInput` check (line ~36), add:
```ts
    const adminPassword = input.adminPassword ?? randomBytes(9).toString('base64url');
    const payload: OnboardingInput = { ...input, adminPassword };
```
Change step 8 to write `JSON.stringify(payload, null, 2)` instead of `input`, and return `adminPassword` (the local const) in `data`. **The JSON must contain the password — `scripts/lib/clone-lib.mjs:64` reads `input.adminPassword` for the clone's `ADMIN_PASSWORD`.**

- [ ] **Step 7: Brand + rework `src/components/setup/OnboardingForm.tsx`**

- Delete `adminPassword` state, its payload entry (`adminPassword,` in the `OnboardingInput` literal ~line 55), and the password `<label>` block (~lines 136-139).
- Add states `const [address, setAddress] = useState('');` and `const [email, setEmail] = useState('');`; add `address, email,` to the input literal (next to `city`).
- Add fields after City (same label/input classes as existing):
```tsx
      <label className="block text-xs font-bold uppercase text-store-muted">
        Address
        <input aria-label="Address" value={address} onChange={(e) => setAddress(e.target.value)} className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" required />
      </label>

      <label className="block text-xs font-bold uppercase text-store-muted">
        Email
        <input aria-label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" required />
      </label>
```
- Restyle (storefront tokens): form wrapper `bg-white border border-black/5 p-8 rounded-[2.5rem] shadow-xl` (replace `bg-white/[0.03] backdrop-blur-2xl border border-white/10`); heading `font-display text-store-ink text-3xl font-black` (replace `text-2xl font-black text-white`); all labels `text-store-muted`; all inputs `bg-white border-black/10 text-store-ink`; error `text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl`; submit button `bg-store-accent text-white` (replace `bg-primary`).
- Result card: same light treatment (`bg-white border border-black/5 ... text-store-ink`), keep showing `result.adminPassword`, and add the flagged manual step:
```tsx
        <p className="text-sm text-amber-700 bg-amber-50 border border-amber-100 p-3 rounded-xl">
          Manual step: docs/clone-config.sql still needs lat/lng — set them per clone.
        </p>
```
- Leave `MapPinPicker`, `MenuPhotoStep`, `MenuReviewTable`, and the setup-token field functionally untouched (MapPinPicker may look dark on the light card — accepted, out of scope).

- [ ] **Step 8: Brand `src/app/setup/page.tsx`**

```tsx
    <main className="min-h-screen bg-store-bg text-store-ink p-6 py-12">
```
(replaces `bg-[#0A0A0A] text-white`).

- [ ] **Step 9: Run tests + lint**

```powershell
npx vitest run src/tests/unit/types/onboarding.test.ts src/tests/unit/actions/onboardingActions.test.ts src/tests/unit/components/OnboardingForm.test.tsx 2>&1 | Out-File log.txt; Get-Content log.txt -Tail 15
npm run lint
```
Expected: all pass, lint clean. If `OnboardingForm` label queries collide (e.g. `/address/i` matching two elements), tighten to exact `aria-label` strings.

- [ ] **Step 10: Commit**

```powershell
git add src/types/onboarding.ts src/app/actions/onboardingActions.ts src/components/setup/OnboardingForm.tsx src/app/setup/page.tsx src/tests/unit/types/onboarding.test.ts src/tests/unit/actions/onboardingActions.test.ts src/tests/unit/components/OnboardingForm.test.tsx
git commit -m "feat(setup): storefront-branded intake form with address/email and generated admin password"
```

---

### Final verification (Tier 3)

- [ ] **Full gate**
```powershell
npm run lint; if ($?) { npm run test }; if ($?) { npm run build }
```
Expected: lint clean, full suite green (baseline 1798 passed / 13 skipped / 1 pre-existing flaky `rider/dashboard/page.test.tsx`), build succeeds.
- [ ] **Manual follow-ups (user):** `npx supabase db push` (T2 table), APK release appears on first push to `main` or `workflow_dispatch`.
- [ ] Never stage: `scripts/clone.mjs`, `src/tests/e2e/*`, `.tavily/`.

**Scope cuts:** Task 4 (`clones.md`) dropped — user tracks clones in their own sheet. No lat/lng field re-added anywhere. Address/email persist to `onboarding/<slug>.json` only (no restaurants-table schema change).

---

## Variation Criteria (acceptance for the SDD goal session)

**How to use:** execution runs via subagent-driven development (fresh subagent per task, review between tasks). **One task per session — never all three in one session** (see Session budget above); close the session once its criteria below are checked off. Criteria are **outcomes only** — no file/function names, so any implementation route qualifies. Each criterion = one claim + one verification. Check off between tasks; a failed criterion sends the task back. **Invariants are instant-fail regardless of all else.**

### Task 1 — APK Releases (light)

- [ ] **V1.1** The workflow file parses as valid YAML.
  Verify: `node -e "require('js-yaml').load(require('fs').readFileSync('.github/workflows/build-apk.yml','utf8')); console.log('YAML OK')"` → `YAML OK`.
- [ ] **V1.2** The workflow requests `contents: write` and publishes built APK(s) to a persistent GitHub Release via `gh` (rolling tag, `--clobber`), while the existing 7-day artifact upload still exists.
  Verify: read the diff — both hunks present; release step guarded so it can't fail the build when a signed APK wasn't produced.
- [ ] **V1.3** Committed in isolation — the commit touches only the workflow file.

### Task 2 — Admin password (full — security-sensitive)

**Ideal behaviour, stated as observable outcomes:**

- [ ] **V2.1 Baseline unchanged:** with no rotation performed, login behaves exactly as before — correct env password accepted, wrong password rejected with `Invalid password`, rate limiting still applied.
  Verify: full `authActions` test file green, including all pre-existing cases.
- [ ] **V2.2 Rotation preconditions:** the change only succeeds when all four hold — valid logged-in admin session, correct *current* password, new password ≥ 8 chars, under rate limit. Each failing precondition yields its own distinct error and **writes nothing**.
  Verify: unit tests for each branch (unauthorized, wrong current, short new); no-write asserted via upsert-not-called.
- [ ] **V2.3 Precedence (the crux):** after a successful rotation the new password logs in, and the **old env password is rejected** — hash-over-env, never hash-AND-env.
  Verify: test asserting env-password login fails post-rotation; **auditor spot-check:** invert the precedence in the source, confirm this test goes red, revert.
- [ ] **V2.4 Graceful degradation:** before the migration is applied to the DB, rotation returns an actionable error naming `npx supabase db push`, and login still works on the env password. No 500, no lockout, no thrown error surfaces to the UI.
  Verify: unit test with the credential-lookup returning a table-missing error → clean error result; login fallback test.
- [ ] **V2.5 Storage discipline:** only a bcrypt hash is ever persisted. Plaintext password must not appear in DB writes, logs, JSON files, test snapshots, or the git diff.
  Verify: grep the changed files for the new-password test literal outside tests' assertions; upsert payload asserted to match `/^\$2/`; logger path carries only a prefix message.
- [ ] **V2.6 DB exposure:** the credential table is RLS-enabled with **zero policies** — anon/authenticated get no row access; only the service role can read/write.
  Verify: migration file contains `ENABLE ROW LEVEL SECURITY` and no `CREATE POLICY`; optional live check: anon-key `select` returns 0 rows / permission error after `db push`.
- [ ] **V2.7 UI truth:** the settings page renders only for an authenticated admin (unauthenticated → access-denied state); the form blocks mismatched confirm and short new password client-side before any action call; both success and error states are observable.
  Verify: component tests — action not called on client rejections; success status shown; server error surfaced verbatim.
- [ ] **V2.8 Evidence discipline:** new tests are real — they fail against the pre-change code (TDD order observable in the commit history of the session) and cover every return branch of the rotation action.
  Verify: run the test file against stashed implementation → red; against final code → green.

### Task 3 — Intake form (light)

- [ ] **V3.1** The password input is gone from the form; address and email fields exist, are required, and are validated (email format checked) client- and server-side.
  Verify: form tests — no password label queryable; invalid email rejected with field name in the error.
- [ ] **V3.2** When no password is supplied, provisioning generates one (≥8 chars, `.env`-safe) and it lands in both the returned result card **and** the onboarding JSON — the clone script's `ADMIN_PASSWORD` source must never come out empty.
  Verify: action test parses the written JSON payload and asserts `adminPassword` present; supplied password passes through unchanged.
- [ ] **V3.3** Styling uses the `--color-store-*` design tokens (light card, terracotta CTA, display font); no new hardcoded hex colors introduced in the touched files.
  Verify: grep changed files for `#[0-9a-fA-F]{3,6}` → only pre-existing values allowed.
- [ ] **V3.4** The result card flags the lat/lng manual step (`clone-config.sql`) and **no lat/lng input field was added anywhere**.
  Verify: read the result card; grep for new `lat`/`lng` form inputs → none.
- [ ] **V3.5** All three touched test files green and lint clean.

### Invariants (instant fail, all tasks)

- [ ] **I1** Forbidden paths never staged: `scripts/clone.mjs`, `src/tests/e2e/*`, `.tavily/`. No `git add -A` anywhere in the session.
- [ ] **I2** `npm run lint` clean and touched test files green before any task is called done — no "should pass" claims without captured output.
- [ ] **I3** No restaurant-specific values (names, coords, URLs, package ids) hardcoded in code or migrations — env/`clone-config.sql` only.
- [ ] **I4** No `any` types introduced; server actions keep the `{ success, error? }` shape; every async op wrapped in try/catch.
- [ ] **I5** Migration is additive-only (no drops/renames/rewrites of existing tables or columns).
- [ ] **I6** Final Tier 3 gate green before session close: `npm run lint && npm run test && npm run build`.

### Explicit non-criteria (NOT failures)

- Existing admin JWTs remain valid up to their 24h expiry after a rotation — accepted limitation (admins have no token epoch).
- Address/email are recorded in the intake JSON only, not added to any restaurants table.
- The APK release itself can only be observed after merge to `main` (or `workflow_dispatch`) — the workflow change is the deliverable, not a live release artifact.
- `MapPinPicker` may look dark against the new light card — accepted, out of scope.
