# Menu Toolbar Redesign + Category Creation — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Execution method:** Subagent-Driven Development (recommended) — dispatch a fresh subagent per task, review each diff before dispatching the next. Execution order: Task 1 → 2 → 3 → 4 → 5.

**Goal:** Replace the wasteful menu-editor header (a full-width empty card holding one button) with a compact toolbar — a slim horizontal Delivery Radius card plus standalone action buttons — and close the category-creation gap by adding a `createCategory` server action with a "New Category" modal wired into the same page.

**Architecture:** `src/components/admin/MenuManagementClient.tsx` keeps owning the page UI. The toolbar becomes a single `flex` row: slim radius card (`flex-1`, horizontal — not square) + action buttons. Categories gain one server action (`createCategory` in `src/app/actions/adminActions.ts`, service-role write following the exact `addMenuItem` pattern) and one small modal component (`CategoryFormModal.tsx`, modeled on `MenuItemFormModal.tsx`). The client keeps categories in local state so a created category appears immediately as a section and in the dish modal's dropdown — no reload needed.

**Tech Stack:** Next.js 16 App Router, React, TypeScript strict, Tailwind v4 (`bg-primary`, `sr-only` available; tokens in `src/app/globals.css` `@theme`), Vitest + Testing Library (jsdom), lucide-react, framer-motion, zod (NOT used for this action — repo action convention is plain inline validation, e.g. `addMenuItem`).

**Verified facts (from exploration — trust these):**
- Zero Playwright specs under `src/tests/e2e/` navigate to `/admin/menu` or use its selectors — the redesign cannot break E2E.
- Exactly two unit test files render `MenuManagementClient`: `src/components/admin/MenuManagementClient.test.tsx` (object-literal mock of `@/app/actions/adminActions`) and `src/tests/unit/components/admin/MenuManagementClient.test.tsx` (hoisted `adminMocks`). Both must gain a `createCategory` key once the component imports it.
- `categories` table (`supabase/migrations/00000000000000_baseline.sql:7-13`): `id UUID PK`, `name TEXT NOT NULL`, `display_order INTEGER`, `is_active BOOLEAN DEFAULT true`, `created_at`. No unique constraint on `name` — duplicate prevention is app-level in this plan (documented limitation).
- RLS: public SELECT only; all writes go through `supabaseAdmin` service-role server actions (`20260909000000_consolidated_rls_lockdown.sql:68-74`). No migration is needed.
- Existing create-paths today: onboarding only (`onboardingActions.ts:94-96`, guarded to empty menus) and seeds (`supabase/seed.sql:5-11`, `e2eMenuSeed.ts`). This plan adds the missing in-app path.
- `getCategories` (`adminActions.ts:401`) is read-only and unused by UI — leave it alone.

**Out of scope / guardrails:**
- NO category rename / delete / reorder / deactivate UI (YAGNI — this plan is create-only).
- NO schema changes, NO migrations, NO seed edits, NO onboarding changes.
- NO changes to `MenuItemFormModal.tsx`, `PriceEditCell.tsx`, item cards (`data-testid="menu-item-card"` stays untouched), settings actions, print pipeline, orders, or riders.
- Do NOT rename the `Add New Dish` button text or the `/admin/menu` route (unit-test selectors depend on the text).
- The repo has unrelated WIP (push notifications). Every `git add` lists ONLY this task's files — never `git add -A`.
- Template rule: all test/demo category names in this plan are generic ('Desserts', 'Drinks') — no restaurant-specific values.

**Verification Criteria (VC) — every criterion below describes the IDEAL real-world behavior and is proven by mocking the runtime at the boundary (the server action's DB, the settings API, the parent callback) and asserting the observable outcome — never by lint/type checks. A goal session is DONE only when VC-1…VC-6 are proven by passing commands; VC-7 needs the user at the machine:**

| # | Ideal real-world behavior (mocked at the boundary) | How it is proven (behavioral mock) | Task |
|---|----------------------------------------------------|------------------------------------|------|
| VC-1 | A real owner creating "Desserts" when "Starters/Main Course" exist → the DB receives exactly `{ name: 'Desserts', display_order: 3, is_active: true }` and the row comes back; typing `"  Drinks  "` → the DB receives `'Drinks'`; typing nothing, 61 chars, or an existing name in any casing → the DB receives NOTHING and an error returns; no admin session → NOTHING is written | Action unit tests: `supabaseAdmin` mocked as the ideal `categories` table (existing rows in → exact insert payload asserted out; duplicate → insert never called) | Task 1 |
| VC-2 | An owner with the modal open: types `"  Desserts  "` and submits → the parent receives exactly `'Desserts'`, once; name empty → submit impossible (disabled), server never called; server still pending → submit disabled (no double-create); server rejects → modal stays open WITH the typed name preserved for a retry | Component tests: parent `onSubmit` mocked as the ideal server callback (resolve true / resolve false / never-resolving pending promise) | Task 2 |
| VC-3 | On the redesigned page, radius `10 → 7` + Save → the settings API receives exactly `{ max_delivery_radius: 7 }`; the settings API rejects → error toast shown and Save re-enables; Add New Dish still opens the dish modal | Integration tests against the real toolbar JSX with `settingsActions` mocked as the ideal API (success + rejection) | Task 3 |
| VC-4 | Full owner flow: click New Category → modal → "Desserts" → submit → exactly one `createCategory('Desserts')` call → modal closes → success toast → a "Desserts" section renders WITHOUT reload → reopening Add New Dish offers "Desserts" in the Category dropdown | Integration tests with `adminActions.createCategory` mocked to return the ideal persisted row | Task 4 |
| VC-5 | Conflict UX: the server rejects with "Category already exists." → error toast carries the server message, modal stays open with the typed name, and NO new section renders (local state untouched) | Integration test with `createCategory` mocked to reject exactly like the real duplicate path | Task 4 |
| VC-6 | Zero regressions in everything the change touches | `npm run lint` + `npx vitest run <4 suites>` + `npm run build` — a regression gate, not a behavior claim | Task 5 |
| VC-7 | Human walkthrough on `/admin/menu` in dev: compact toolbar visible, real category created appears as a section and in the dish modal dropdown, radius still saves, duplicate attempt shows the error toast | User at the machine | Task 5 |

---

### Task 1: `createCategory` server action — test-first

**Files:**
- Modify: `src/app/actions/adminActions.ts` (insert new action after `getCategories`, which ends at line 416)
- Modify: `src/tests/unit/actions/adminActions.test.ts` (import list lines 43-54; new `describe` block after the `getCategories` describe, which ends at line 602)

**Interfaces:**
- Consumes: `supabaseAdmin` (`@/lib/supabaseAdmin`), `verifyAdminSession` (`@/lib/auth`), `logger`, `revalidatePath` — all already imported in `adminActions.ts`.
- Produces: `createCategory(name: string): Promise<{ success: boolean; data?: CategoryRow | null; error?: string }>` where `CategoryRow` is the inserted `categories` row (`{ id, name, display_order, is_active, created_at }`). Task 4 imports this exact name.

- [ ] **Step 1: Write the failing tests**

In `src/tests/unit/actions/adminActions.test.ts`, add `createCategory` to the import block (after `getCategories`, line 51):

```ts
  getCategories,
  createCategory,
```

Then insert this `describe` block immediately after the `getCategories` describe block (after line 602):

```ts
  describe('createCategory', () => {
    const VALID_CAT = 'c1a2b3c4-d5e6-7890-1234-567890abcdef';

    it('creates a category with the next display_order', async () => {
      mocks.mockSelect.mockResolvedValueOnce({
        data: [
          { id: 'cat-1', name: 'Starters', display_order: 1 },
          { id: 'cat-2', name: 'Main Course', display_order: 2 },
        ],
        error: null,
      });
      mocks.mockInsert.mockReturnValue({
        select: () => ({ single: () => Promise.resolve({ data: { id: VALID_CAT, name: 'Desserts', display_order: 3, is_active: true }, error: null }) }),
      });
      const result = await createCategory('Desserts');
      expect(result.success).toBe(true);
      expect(result.data?.name).toBe('Desserts');
      expect(mocks.mockInsert).toHaveBeenCalledWith([{ name: 'Desserts', display_order: 3, is_active: true }]);
    });

    it('trims the name before insert', async () => {
      mocks.mockSelect.mockResolvedValueOnce({ data: [], error: null });
      mocks.mockInsert.mockReturnValue({
        select: () => ({ single: () => Promise.resolve({ data: { id: VALID_CAT, name: 'Drinks', display_order: 1, is_active: true }, error: null }) }),
      });
      await createCategory('  Drinks  ');
      expect(mocks.mockInsert).toHaveBeenCalledWith([{ name: 'Drinks', display_order: 1, is_active: true }]);
    });

    it('rejects an empty name', async () => {
      const result = await createCategory('   ');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Category name is required.');
      expect(mocks.mockInsert).not.toHaveBeenCalled();
    });

    it('rejects a name longer than 60 characters', async () => {
      const result = await createCategory('x'.repeat(61));
      expect(result.success).toBe(false);
      expect(result.error).toBe('Category name must be 60 characters or fewer.');
      expect(mocks.mockInsert).not.toHaveBeenCalled();
    });

    it('rejects a case-insensitive duplicate', async () => {
      mocks.mockSelect.mockResolvedValueOnce({
        data: [{ id: 'cat-1', name: 'starters', display_order: 1 }],
        error: null,
      });
      const result = await createCategory('Starters');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Category already exists.');
      expect(mocks.mockInsert).not.toHaveBeenCalled();
    });

    it('returns the read error when the categories query fails', async () => {
      mocks.mockSelect.mockResolvedValueOnce({ data: null, error: { message: 'boom' } });
      const result = await createCategory('Desserts');
      expect(result.success).toBe(false);
      expect(result.error).toBe('boom');
    });

    it('rejects without an admin session', async () => {
      mocks.mockVerifyAdminSession.mockResolvedValueOnce({ success: false, error: 'Unauthorized' });
      const result = await createCategory('Desserts');
      expect(result.success).toBe(false);
      expect(result.error).toBe('Unauthorized');
      expect(mocks.mockInsert).not.toHaveBeenCalled();
    });
  });
```

- [ ] **Step 2: Run the tests — expect FAIL (red)**

Run: `npx vitest run src/tests/unit/actions/adminActions.test.ts`
Expected: the suite fails to run with `does not provide an export named 'createCategory'` (the action does not exist yet). All other tests in the file are unaffected once the export exists — that is proven in Step 4.

- [ ] **Step 3: Implement the action**

In `src/app/actions/adminActions.ts`, insert after the `getCategories` function (after its closing `}` on line 416, before `deleteMenuItem`):

```ts
export async function createCategory(name: string) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed) return { success: false, error: 'Category name is required.' };
  if (trimmed.length > 60) return { success: false, error: 'Category name must be 60 characters or fewer.' };

  const { data: existing, error: readError } = await supabaseAdmin
    .from('categories')
    .select('id, name, display_order');

  if (readError) {
    logger.error('Failed to read categories:', readError);
    return { success: false, error: readError.message };
  }

  const rows = (existing ?? []) as { name: string; display_order: number | null }[];
  if (rows.some((c) => c.name.toLowerCase() === trimmed.toLowerCase())) {
    return { success: false, error: 'Category already exists.' };
  }

  const maxOrder = rows.reduce((max, c) => Math.max(max, c.display_order ?? 0), 0);

  const { data, error } = await supabaseAdmin
    .from('categories')
    .insert([{ name: trimmed, display_order: maxOrder + 1, is_active: true }])
    .select()
    .single();

  if (error) {
    logger.error('Failed to create category:', error);
    return { success: false, error: error.message };
  }

  revalidatePath('/admin/menu');
  revalidatePath('/');
  return { success: true, data };
}
```

Notes: one `select` call serves both the duplicate check and the `display_order` computation (category counts are tiny — no pagination needed). Insert shape is an array, matching `addMenuItem` (`adminActions.ts:351`).

- [ ] **Step 4: Run the tests — expect PASS (green)**

Run: `npx vitest run src/tests/unit/actions/adminActions.test.ts`
Expected: all tests PASS, including the 7 new `createCategory` tests and every pre-existing test in the file.

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/adminActions.ts src/tests/unit/actions/adminActions.test.ts
git commit -m "feat: add createCategory server action with validation"
```

---

### Task 2: `CategoryFormModal` component — test-first

**Files:**
- Create: `src/components/admin/CategoryFormModal.tsx`
- Create: `src/tests/unit/components/admin/CategoryFormModal.test.tsx`

**Interfaces:**
- Consumes: `framer-motion` (`motion`, `AnimatePresence`), `lucide-react` (`X`, `Loader2`, `Plus`) — both already project dependencies.
- Produces: default export `CategoryFormModal` with props `{ isOpen: boolean; onClose: () => void; onSubmit: (name: string) => Promise<boolean> }`. Task 4 imports this exact signature. The modal never closes itself — the parent closes it by flipping `isOpen` (same contract as `MenuItemFormModal`).

- [ ] **Step 1: Write the failing component tests**

Create `src/tests/unit/components/admin/CategoryFormModal.test.tsx`:

```tsx
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import CategoryFormModal from '@/components/admin/CategoryFormModal';

describe('CategoryFormModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when closed', () => {
    render(<CategoryFormModal isOpen={false} onClose={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.queryByText('New Category')).not.toBeInTheDocument();
  });

  it('renders the form when open', () => {
    render(<CategoryFormModal isOpen={true} onClose={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByText('New Category')).toBeInTheDocument();
    expect(screen.getByLabelText(/Category Name/i)).toBeInTheDocument();
  });

  it('disables submit while the name is empty and never calls the server', () => {
    const onSubmit = vi.fn();
    render(<CategoryFormModal isOpen={true} onClose={vi.fn()} onSubmit={onSubmit} />);
    const submitBtn = screen.getByRole('button', { name: /Create Category/i });
    expect(submitBtn).toBeDisabled();
    fireEvent.click(submitBtn);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('submits the trimmed name', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    render(<CategoryFormModal isOpen={true} onClose={vi.fn()} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Category Name/i), { target: { value: '  Desserts  ' } });
    fireEvent.click(screen.getByRole('button', { name: /Create Category/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('Desserts'));
  });

  it('stays open and re-enables the button when onSubmit resolves false', async () => {
    const onSubmit = vi.fn().mockResolvedValue(false);
    render(<CategoryFormModal isOpen={true} onClose={vi.fn()} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Category Name/i), { target: { value: 'Desserts' } });
    const submitBtn = screen.getByRole('button', { name: /Create Category/i });
    fireEvent.click(submitBtn);
    await waitFor(() => expect(submitBtn).not.toBeDisabled());
    expect(screen.getByLabelText(/Category Name/i)).toBeInTheDocument();
    expect(screen.getByDisplayValue('Desserts')).toBeInTheDocument();
  });

  it('disables submit while submitting', async () => {
    let resolveSubmit: (v: boolean) => void = () => {};
    const onSubmit = vi.fn().mockImplementation(() => new Promise<boolean>((r) => { resolveSubmit = r; }));
    render(<CategoryFormModal isOpen={true} onClose={vi.fn()} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Category Name/i), { target: { value: 'Desserts' } });
    const submitBtn = screen.getByRole('button', { name: /Create Category/i });
    fireEvent.click(submitBtn);
    await waitFor(() => expect(submitBtn).toBeDisabled());
    resolveSubmit(true);
    await waitFor(() => expect(submitBtn).not.toBeDisabled());
  });
});
```

- [ ] **Step 2: Run the tests — expect FAIL (red)**

Run: `npx vitest run src/tests/unit/components/admin/CategoryFormModal.test.tsx`
Expected: FAIL — `Cannot find module '@/components/admin/CategoryFormModal'`.

- [ ] **Step 3: Implement the component**

Create `src/components/admin/CategoryFormModal.tsx`:

```tsx
'use client';

import { useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, Loader2, Plus } from 'lucide-react';

type CategoryFormModalProps = {
  isOpen: boolean;
  onClose: () => void;
  onSubmit: (name: string) => Promise<boolean>;
};

export default function CategoryFormModal({ isOpen, onClose, onSubmit }: CategoryFormModalProps) {
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) setName('');
  }, [isOpen]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    try {
      await onSubmit(name.trim());
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-0 md:p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
          />
          <motion.div
            initial={{ scale: 0.9, opacity: 0, y: 20 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.9, opacity: 0, y: 20 }}
            className="bg-white w-full h-full md:h-auto md:max-w-md md:rounded-[2.5rem] shadow-2xl relative z-10 overflow-auto md:overflow-hidden"
          >
            <div className="p-8">
              <div className="flex items-center justify-between mb-8">
                <div>
                  <h2 className="font-heading text-2xl font-bold text-slate-900">New Category</h2>
                  <p className="text-slate-500 text-sm">Group dishes under a new section.</p>
                </div>
                <button
                  onClick={onClose}
                  aria-label="Close"
                  className="p-2 bg-slate-50 text-slate-400 hover:text-slate-600 rounded-full transition-colors"
                >
                  <X size={24} />
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-6">
                <div>
                  <label htmlFor="categoryName" className="block text-xs font-bold text-slate-400 uppercase tracking-widest mb-2 px-1">Category Name</label>
                  <input
                    id="categoryName"
                    type="text"
                    placeholder="e.g. Desserts"
                    maxLength={60}
                    className="w-full bg-slate-50 border-0 rounded-2xl p-4 text-slate-900 placeholder:text-slate-300 focus:ring-2 focus:ring-orange-500 transition-all outline-none"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                  />
                </div>

                <div className="pt-4 flex gap-3">
                  <button
                    type="button"
                    onClick={onClose}
                    className="flex-1 py-4 px-6 bg-slate-50 text-slate-500 rounded-2xl font-black uppercase tracking-widest hover:bg-slate-100 transition-all border border-slate-100"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting || !name.trim()}
                    className="flex-[2] py-4 px-6 bg-primary text-white rounded-2xl font-black uppercase tracking-widest hover:scale-[1.02] active:scale-[0.98] transition-all shadow-xl shadow-primary/30 flex items-center justify-center gap-2 disabled:opacity-50 disabled:hover:scale-100"
                  >
                    {submitting ? <Loader2 className="animate-spin" size={20} /> : (<><Plus size={20} /> Create Category</>)}
                  </button>
                </div>
              </form>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
```

Notes: mirrors `MenuItemFormModal` structure (backdrop click closes, `AnimatePresence`, uppercase labels). `maxLength={60}` matches the server-side 60-char limit from Task 1. The `disabled:hover:scale-100` guard prevents the hover-scale fighting the disabled state.

- [ ] **Step 4: Run the tests — expect PASS (green)**

Run: `npx vitest run src/tests/unit/components/admin/CategoryFormModal.test.tsx`
Expected: all 6 tests PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/admin/CategoryFormModal.tsx src/tests/unit/components/admin/CategoryFormModal.test.tsx
git commit -m "feat: add CategoryFormModal component"
```

---

### Task 3: Compact toolbar — remove the empty card, slim the radius card (refactor with characterization tests)

**Files:**
- Modify: `src/tests/unit/components/admin/MenuManagementClient.test.tsx` (settings mock lines 34-37; integration describe ends at line 221)
- Modify: `src/components/admin/MenuManagementClient.tsx` (replace lines 170-213)

**Interfaces:**
- Consumes: nothing new. Same `radius`, `radiusLoading`, `handleUpdateRadius`, `handleOpenAddModal` — unchanged.
- Produces: new toolbar JSX; Task 4 inserts the "New Category" button into the actions container (marked with a comment in the new code).

**Design (what changes visually):**
- DELETE the empty full-width card (`lines 171-178`) that existed only to hold the button.
- The Delivery Radius becomes a slim horizontal strip: `flex-1` card, icon + small heading on the left, inline KM input, inline Save button; hint text only on `xl`+; stacks on mobile. Wide and short — not square.
- "Add New Dish" becomes a standalone button in the same row (right side on `lg`+, full-width under the card on mobile).

- [ ] **Step 1: Hoist the settings mock so call assertions are possible**

In `src/tests/unit/components/admin/MenuManagementClient.test.tsx`, add a hoisted block next to `adminMocks` (after line 30):

```ts
const settingsMocks = vi.hoisted(() => ({
  getAppSettings: vi.fn().mockResolvedValue({ success: true, data: { max_delivery_radius: 10 } }),
  updateAppSettings: vi.fn().mockResolvedValue({ success: true }),
}));
```

and replace the existing inline settings mock (lines 34-37) with:

```ts
vi.mock('@/app/actions/settingsActions', () => settingsMocks);
```

- [ ] **Step 2: Add the characterization tests (guard behavior across the layout swap)**

Append inside the `describe('MenuManagementClient integration')` block (before its closing `});` at line 221):

```tsx
  it('saves the delivery radius from the compact toolbar', async () => {
    render(<MenuManagementClient initialItems={[mockItem]} categories={categories} />);
    const radiusInput = await screen.findByLabelText(/Maximum Delivery Radius/i);
    fireEvent.change(radiusInput, { target: { value: '7' } });
    fireEvent.click(screen.getByText('Save Radius'));
    await waitFor(() => expect(settingsMocks.updateAppSettings).toHaveBeenCalledWith({ max_delivery_radius: 7 }));
  });

  it('shows an error toast and re-enables Save when the radius save fails', async () => {
    settingsMocks.updateAppSettings.mockResolvedValueOnce({ success: false, error: 'nope' });
    render(<MenuManagementClient initialItems={[mockItem]} categories={categories} />);
    const radiusInput = await screen.findByLabelText(/Maximum Delivery Radius/i);
    fireEvent.change(radiusInput, { target: { value: '7' } });
    fireEvent.click(screen.getByText('Save Radius'));
    await waitFor(() => expect(toastPush).toHaveBeenCalledWith('Failed to update radius: nope', 'error'));
    expect(screen.getByText('Save Radius')).not.toBeDisabled();
  });
```

- [ ] **Step 3: Run it — expect PASS against the OLD layout**

Run: `npx vitest run src/tests/unit/components/admin/MenuManagementClient.test.tsx`
Expected: PASS. These are characterization tests: they must pass BEFORE the JSX swap (proving they exercise the real code path through `handleUpdateRadius`), and they must still pass AFTER. They pin behavior while the layout changes — jsdom cannot assert visual compactness, so VC-7 covers that.

- [ ] **Step 4: Replace the toolbar JSX**

In `src/components/admin/MenuManagementClient.tsx`, replace lines 170-213 (from `{/* Header Actions */}` through the closing `</div>` of the delivery card wrapper — the block quoted below) with the new toolbar:

Old code (exact):

```tsx
      {/* Header Actions */}
      <div className="flex flex-col gap-6">
        <div className="flex items-center justify-end gap-6 bg-white p-5 md:p-8 rounded-3xl border border-slate-100 shadow-sm relative overflow-hidden group">
          <button
            onClick={handleOpenAddModal}
            className="flex items-center justify-center gap-2 bg-primary text-white px-6 py-4 md:py-3 rounded-2xl font-black uppercase tracking-widest hover:scale-105 active:scale-95 transition-all shadow-lg shadow-primary/20"
          >
            <Plus size={20} /> Add New Dish
          </button>
        </div>

        {/* Delivery Settings Card */}
        <div className="bg-white p-6 md:p-8 rounded-3xl border border-slate-100 shadow-sm">
          <h2 className="text-sm font-black text-slate-400 uppercase tracking-widest mb-4 flex items-center gap-2">
            <TrendingUp size={16} className="text-primary" />
            Delivery Settings
          </h2>
          <div className="flex flex-col sm:flex-row items-center gap-6">
            <div className="flex-1 w-full">
              <label htmlFor="maxRadius" className="block text-xs font-bold text-slate-500 mb-2">Maximum Delivery Radius (Kilometers)</label>
              <div className="relative">
                <input
                  id="maxRadius"
                  type="number"
                  value={radius}
                  onChange={(e) => setRadius(parseFloat(e.target.value))}
                  className="w-full bg-slate-50 border-2 border-slate-100 rounded-2xl p-4 pl-12 font-black text-slate-900 focus:border-primary outline-none transition-all"
                  placeholder="e.g. 10"
                />
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 font-bold">KM</span>
              </div>
            </div>
            <button
              onClick={handleUpdateRadius}
              disabled={radiusLoading}
              className="w-full sm:w-auto bg-slate-900 text-white px-8 py-4 rounded-2xl font-black uppercase tracking-widest hover:bg-slate-800 transition-all flex items-center justify-center gap-2"
            >
              {radiusLoading ? <Loader2 className="animate-spin" size={20} /> : <Save size={20} />}
              Save Radius
            </button>
          </div>
          <p className="mt-3 text-[10px] font-bold text-slate-400 uppercase tracking-tight">
            Orders beyond this distance will be automatically rejected at checkout.
          </p>
        </div>
      </div>
```

New code (exact):

```tsx
      {/* Toolbar: slim delivery-radius card + menu actions */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-stretch">
        {/* Delivery Radius — compact horizontal card (not square) */}
        <div className="flex-1 bg-white px-5 py-4 rounded-2xl border border-slate-100 shadow-sm flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4">
          <div className="flex items-center gap-2 shrink-0">
            <TrendingUp size={16} className="text-primary" />
            <h2 className="text-xs font-black text-slate-400 uppercase tracking-widest">Delivery Radius</h2>
          </div>
          <div className="relative w-full sm:w-40 shrink-0">
            <label htmlFor="maxRadius" className="sr-only">Maximum Delivery Radius (Kilometers)</label>
            <input
              id="maxRadius"
              type="number"
              value={radius}
              onChange={(e) => setRadius(parseFloat(e.target.value))}
              className="w-full bg-slate-50 border-2 border-slate-100 rounded-xl py-3 pl-10 pr-3 font-black text-slate-900 focus:border-primary outline-none transition-all"
              placeholder="e.g. 10"
            />
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 text-xs font-bold">KM</span>
          </div>
          <p className="hidden xl:block flex-1 text-[10px] font-bold text-slate-400 uppercase tracking-tight">
            Orders beyond this distance are automatically rejected at checkout.
          </p>
          <button
            onClick={handleUpdateRadius}
            disabled={radiusLoading}
            className="shrink-0 bg-slate-900 text-white px-5 py-3 rounded-xl font-black uppercase tracking-widest text-xs hover:bg-slate-800 transition-all flex items-center justify-center gap-2"
          >
            {radiusLoading ? <Loader2 className="animate-spin" size={18} /> : <Save size={18} />}
            Save Radius
          </button>
        </div>

        {/* Menu actions */}
        <div className="flex flex-col sm:flex-row gap-3 shrink-0 lg:self-center">
          <button
            onClick={handleOpenAddModal}
            className="flex items-center justify-center gap-2 bg-primary text-white px-6 py-4 rounded-2xl font-black uppercase tracking-widest hover:scale-105 active:scale-95 transition-all shadow-lg shadow-primary/20"
          >
            <Plus size={20} /> Add New Dish
          </button>
        </div>
      </div>
```

Accessibility notes: the visible label becomes the card heading ("Delivery Radius"); the full label text moves to an `sr-only` `<label htmlFor="maxRadius">` so `getByLabelText(/Maximum Delivery Radius/i)` and screen readers still resolve it. `sr-only` is already used in the codebase (`CheckoutForm.tsx:912`).

- [ ] **Step 5: Run all three menu suites — expect PASS**

Run: `npx vitest run src/tests/unit/components/admin/MenuManagementClient.test.tsx src/components/admin/MenuManagementClient.test.tsx`
Expected: all tests PASS — including the new radius test, the existing "Add New Dish opens modal" tests, and the price-edit/add-item integration tests.

- [ ] **Step 6: Commit**

```bash
git add src/components/admin/MenuManagementClient.tsx src/tests/unit/components/admin/MenuManagementClient.test.tsx
git commit -m "refactor: compact menu toolbar — slim radius card, standalone add button"
```

---

### Task 4: Wire "New Category" into the menu page — test-first

**Files:**
- Modify: `src/tests/unit/components/admin/MenuManagementClient.test.tsx` (`adminMocks` lines 23-30; new integration tests in the describe ending at line 221)
- Modify: `src/components/admin/MenuManagementClient.test.tsx` (object-literal mock lines 6-13)
- Modify: `src/components/admin/MenuManagementClient.tsx` (imports lines 6-28; state block lines 42-49; toolbar actions container from Task 3; `displayCategories` lines 162-165; modal render lines 329-337)

**Interfaces:**
- Consumes: `createCategory(name: string)` from Task 1 (`{ success, data?, error? }`); `CategoryFormModal` from Task 2 (`{ isOpen, onClose, onSubmit: (name) => Promise<boolean> }`).
- Produces: local `cats` state (`CategoryData[]`) initialized from the `categories` prop; `handleCreateCategory(name: string): Promise<boolean>`. No prop/route changes — the page contract (`initialItems`, `categories`) is untouched.

- [ ] **Step 1: Add `createCategory` to BOTH adminActions mocks**

In `src/tests/unit/components/admin/MenuManagementClient.test.tsx`, extend `adminMocks` (after `uploadDishImage`, line 29):

```ts
  createCategory: vi.fn().mockResolvedValue({ success: true, data: { id: 'cat-new', name: 'Desserts', display_order: 3, is_active: true } }),
```

In `src/components/admin/MenuManagementClient.test.tsx`, extend the object-literal mock (after `uploadDishImage: vi.fn(),` line 12):

```ts
  createCategory: vi.fn(),
```

- [ ] **Step 2: Write the failing integration tests**

Append inside `describe('MenuManagementClient integration')` (after the radius test from Task 3):

```tsx
  it('creates a category and renders its section without reload', async () => {
    render(<MenuManagementClient initialItems={[mockItem]} categories={categories} />);
    fireEvent.click(screen.getByRole('button', { name: /new category/i }));
    fireEvent.change(await screen.findByLabelText(/Category Name/i), { target: { value: 'Desserts' } });
    fireEvent.click(screen.getByRole('button', { name: /create category/i }));
    await waitFor(() => expect(adminMocks.createCategory).toHaveBeenCalledWith('Desserts'));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Desserts' })).toBeInTheDocument());
    expect(toastPush).toHaveBeenCalledWith('Category created!', 'success');
    expect(screen.queryByLabelText(/Category Name/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText('Add New Dish'));
    await waitFor(() => expect(screen.getByRole('option', { name: 'Desserts' })).toBeInTheDocument());
  });

  it('keeps the category modal open and toasts on failure', async () => {
    adminMocks.createCategory.mockResolvedValueOnce({ success: false, error: 'Category already exists.' });
    render(<MenuManagementClient initialItems={[mockItem]} categories={categories} />);
    fireEvent.click(screen.getByRole('button', { name: /new category/i }));
    fireEvent.change(await screen.findByLabelText(/Category Name/i), { target: { value: 'Desserts' } });
    fireEvent.click(screen.getByRole('button', { name: /create category/i }));
    await waitFor(() => expect(toastPush).toHaveBeenCalledWith('Failed to create category: Category already exists.', 'error'));
    expect(screen.getByLabelText(/Category Name/i)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Desserts' })).not.toBeInTheDocument();
  });
```

- [ ] **Step 3: Run — expect FAIL (red)**

Run: `npx vitest run src/tests/unit/components/admin/MenuManagementClient.test.tsx`
Expected: FAIL — `Unable to find role="button" with name /new category/i` (button does not exist yet).

- [ ] **Step 4: Implement the wiring**

In `src/components/admin/MenuManagementClient.tsx`:

1. Extend the adminActions import (lines 17-23) and lucide import (lines 6-16):

```ts
import {
  addMenuItem,
  updateMenuItem,
  deleteMenuItem,
  toggleItemAvailability,
  updateItemPrice,
  createCategory,
} from '@/app/actions/adminActions';
```

```ts
import {
  Save,
  ChefHat,
  Eye,
  EyeOff,
  TrendingUp,
  Plus,
  Trash2,
  Edit2,
  Loader2,
  FolderPlus,
} from 'lucide-react';
```

2. Add the component import (after line 28, next to `PriceEditCell`):

```ts
import CategoryFormModal from './CategoryFormModal';
```

3. Add state (after the modal state block, line 45):

```ts
  const [cats, setCats] = useState<CategoryData[]>(categories);
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
```

4. Add the handler (after `handleOpenEditModal`, line 84):

```ts
  const handleCreateCategory = async (name: string): Promise<boolean> => {
    const result = await createCategory(name);
    if (!result.success) {
      push('Failed to create category: ' + result.error, 'error');
      return false;
    }
    if (result.data) {
      setCats(prev => [...prev, result.data as CategoryData]);
    }
    setIsCategoryModalOpen(false);
    push('Category created!', 'success');
    return true;
  };
```

5. Point the derived list at `cats` (lines 163-165):

```ts
  const displayCategories = cats.length > 0
    ? cats
    : Array.from(new Set(items.map(i => i.category || 'Uncategorized'))).map(name => ({ id: name, name } as CategoryData));
```

6. Add the button to the toolbar actions container from Task 3 (inside the `{/* Menu actions */}` div, BEFORE the Add New Dish button):

```tsx
          <button
            onClick={() => setIsCategoryModalOpen(true)}
            className="flex items-center justify-center gap-2 bg-white text-slate-900 border-2 border-slate-200 px-6 py-4 rounded-2xl font-black uppercase tracking-widest hover:border-slate-300 hover:scale-105 active:scale-95 transition-all"
          >
            <FolderPlus size={20} /> New Category
          </button>
```

7. Pass `cats` to the dish modal (line 333): change `categories={categories}` to `categories={cats}`.

8. Render the category modal before `MenuItemFormModal` (line 329):

```tsx
      <CategoryFormModal
        isOpen={isCategoryModalOpen}
        onClose={() => setIsCategoryModalOpen(false)}
        onSubmit={handleCreateCategory}
      />
```

- [ ] **Step 5: Run both menu suites — expect PASS (green)**

Run: `npx vitest run src/tests/unit/components/admin/MenuManagementClient.test.tsx src/components/admin/MenuManagementClient.test.tsx`
Expected: all tests PASS — the 2 new integration tests plus every pre-existing test in both files.

- [ ] **Step 6: Commit**

```bash
git add src/components/admin/MenuManagementClient.tsx src/components/admin/CategoryFormModal.tsx src/tests/unit/components/admin/MenuManagementClient.test.tsx src/components/admin/MenuManagementClient.test.tsx
git commit -m "feat: wire New Category button into menu management"
```

---

### Task 5: Verification (tier 2) + human walkthrough — no project code

**Files:** none (verification only)

- [ ] **Step 1: Lint**

Run: `npm run lint`
Expected: zero errors (warnings allowed if pre-existing — compare against the count before this branch's changes).

- [ ] **Step 2: Run every touched suite**

Run:

```
npx vitest run src/tests/unit/actions/adminActions.test.ts src/tests/unit/components/admin/CategoryFormModal.test.tsx src/tests/unit/components/admin/MenuManagementClient.test.tsx src/components/admin/MenuManagementClient.test.tsx
```

Expected: all PASS.

- [ ] **Step 3: Production build**

Run: `npm run build`
Expected: build succeeds with no type errors.

- [ ] **Step 4: No commit** — verification only. If anything fails, fix within the already-committed files and re-run from Step 1.

- [ ] **Step 5: Human walkthrough (VC-7, user at the machine)**

Run `npm run dev`, log in as owner, open `/admin/menu`:

1. The page opens with a **compact single toolbar row**: slim Delivery Radius card (wide, short — not square) + "New Category" and "Add New Dish" buttons. The old empty card is gone; categories start much higher.
2. Change the radius to `7`, click **Save Radius** → success toast; reload → value persists.
3. Click **New Category** → modal opens → enter a real name → **Create Category** → modal closes, success toast, a new section heading appears immediately (no reload), and the new category is selectable in **Add New Dish → Category** dropdown.
4. Try creating the same category again (case variations) → error toast "Failed to create category: Category already exists." and the modal stays open.
5. Click **Add New Dish** → dish modal still works end-to-end.

Known limitations to state in the final report:
- Duplicate prevention is app-level only (no DB unique constraint) — two concurrent creates could theoretically double-insert. Acceptable for a single-owner admin UI; a future migration can add a unique index.
- No rename/delete/reorder for categories yet — out of scope (create-only).
- No Playwright coverage for `/admin/menu` exists today; this plan deliberately adds none (E2E scope creep) — unit suites + the human walkthrough are the tier-appropriate proof.

---

## Self-Review (done at plan-writing time)

1. **Spec coverage:** empty-card removal ✓ (Task 3); slim non-square radius card ✓ (Task 3, horizontal `flex-1` strip); standalone add-menu button ✓ (Task 3); category creation gap closed with action + UI ✓ (Tasks 1, 2, 4); "how do I create a category" answer verified against code and reflected in architecture ✓.
2. **Placeholders:** none — every step has exact code, exact commands, and expected output.
3. **Type consistency:** `createCategory(name: string)` signature identical in Tasks 1/4; `CategoryFormModal` props `{ isOpen, onClose, onSubmit }` identical in Tasks 2/4; `cats: CategoryData[]` used consistently; `CategoryData` from `@/types/menu` matches the insert result shape (`id, name, display_order, is_active`); mock keys (`createCategory`, `settingsMocks`) consistent across both test files.
4. **Test-file location:** new component suite placed in `src/tests/unit/components/admin/` (runs via default Vitest include — verified `vitest.config.ts` has no custom `test.include`).
5. **Behavioral VCs:** every VC row names the mocked boundary (ideal DB / ideal settings API / ideal parent callback) and the observable outcome asserted — no lint-style criteria. Lint/build appears only as the VC-6 regression gate, and the visual "compactness" claim is explicitly deferred to the VC-7 human walkthrough (jsdom cannot see pixels).
