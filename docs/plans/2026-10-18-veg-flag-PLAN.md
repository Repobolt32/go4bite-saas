# Veg / Non-Veg Flag + Filter Implementation Plan (Spec Part B)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Render the FSSAI veg/non-veg mark on every dish card, let admins set the per-dish `is_veg` flag, and add a client-side "Veg only" filter — all restaurant-neutral.

**Architecture:** `menu_items.is_veg` already exists in the DB (`BOOLEAN DEFAULT true`, backfilled by `20260531000100_add_is_veg_to_menu_items.sql`). The work is: surface it through the admin CRUD allow-lists and modal, redesign the card mark (green circle-in-square = veg, brown triangle-in-square = non-veg, replacing the deprecated red dot), and add a pure client-side filter that never touches the cart. No new tables, no new API calls.

**Tech Stack:** Next.js App Router + Server Actions, Supabase Postgres, TypeScript strict, Tailwind v4 utility classes, Vitest + Testing Library.

## Global Constraints

- Server Actions return `{ success, data?, error? }`; every async path wrapped in try/catch (existing menu actions are the exception style — keep their early-return shape).
- **No restaurant-specific values** in code, migrations, or tests. `is_veg`/`Veg only` are not TEMPLATE-DRIFT forbidden literals, but never introduce names/coords/brands.
- TypeScript strict — no `any`.
- Never spread caller input into an insert/update — use explicit allow-lists (existing pattern in `adminActions.ts`).
- Verification tier for this plan: **Tier 1** (`npm run lint` + targeted `npx vitest run`) after each task; **Tier 2** (`npm run build`) once at the end.

**Backfill decision (locked for this plan):** existing dishes keep the DB default (`is_veg = true`) plus the pre-existing heuristic backfill from `20260531000100` (chicken/mutton/egg/fish/meat → false). No new backfill migration. Admins flip individual dishes via the modal. The template seed is updated to set `is_veg` explicitly so intent is documented.

---

### Task 1: Persist `is_veg` through admin menu actions

**Files:**
- Modify: `src/app/actions/adminActions.ts:344-478`
- Test: `src/tests/unit/actions/menuVeg.test.ts` (new)

**Interfaces:**
- Produces:
  - `addMenuItem(item: { name: string; price: number; category: string; category_id?: string; image_url?: string; is_available: boolean; tags?: unknown; is_veg?: boolean })`
  - `updateMenuItem(id: string, updates: { name?: string; price?: number; category?: string; category_id?: string; image_url?: string; is_available?: boolean; is_veg?: boolean })`

- [ ] **Step 1: Write the failing test**

Create `src/tests/unit/actions/menuVeg.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => {
  const single = vi.fn();
  const select = vi.fn(() => ({ single }));
  const insert = vi.fn(() => ({ select, single }));
  const eq = vi.fn(() => ({ select, single }));
  const update = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ insert, update, select }));
  return { from, insert, update, eq, select, single };
});

const auth = vi.hoisted(() => ({ verifyAdminSession: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: mocks.from } }));
vi.mock('@/lib/auth', () => ({ verifyAdminSession: auth.verifyAdminSession }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { addMenuItem, updateMenuItem } from '@/app/actions/adminActions';

beforeEach(() => {
  vi.clearAllMocks();
  auth.verifyAdminSession.mockResolvedValue({ success: true, session: { role: 'admin' } });
  mocks.single.mockResolvedValue({ data: { id: 'd1', name: 'Paneer' }, error: null });
});

describe('addMenuItem is_veg', () => {
  it('inserts is_veg:false when the admin marks a dish non-veg', async () => {
    await addMenuItem({
      name: 'Chicken Tikka', price: 300, category: 'Starters',
      is_available: true, is_veg: false,
    });
    const payload = mocks.insert.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.is_veg).toBe(false);
  });

  it('defaults to is_veg:true when not provided', async () => {
    await addMenuItem({ name: 'Roti', price: 20, category: 'Breads', is_available: true });
    const payload = mocks.insert.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.is_veg).toBe(true);
  });
});

describe('updateMenuItem is_veg', () => {
  it('adds an is_veg branch to the update allow-list', async () => {
    await updateMenuItem('11111111-1111-4111-8111-111111111111', { is_veg: false });
    const payload = mocks.update.mock.calls[0][0] as Record<string, unknown>;
    expect(payload.is_veg).toBe(false);
  });

  it('rejects a non-boolean is_veg', async () => {
    const res = await updateMenuItem('11111111-1111-4111-8111-111111111111', {
      is_veg: 'yes' as unknown as boolean,
    });
    expect(res.success).toBe(false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/actions/menuVeg.test.ts`
Expected: FAIL — `payload.is_veg` is `undefined` (allow-lists omit it today).

- [ ] **Step 3: Implement the allow-list changes**

In `src/app/actions/adminActions.ts`, change the `addMenuItem` signature to include `is_veg?: boolean;`, and add it to the insert object (after `tags`):

```ts
  const { data, error } = await supabaseAdmin
    .from('menu_items')
    .insert({
      name,
      price: item.price,
      category_id: item.category_id || null,
      image_url: item.image_url || null,
      is_available: item.is_available !== false,
      is_veg: item.is_veg !== false,
      tags: sanitizeTags(item.tags),
    })
    .select()
    .single();
```

Then in `updateMenuItem`: add `is_veg?: boolean;` to the `updates` param type and to the local `updateData` type, and add a validation branch after the `is_available` branch (line ~451):

```ts
  if (raw.is_veg !== undefined) {
    if (typeof raw.is_veg !== 'boolean') return { success: false, error: 'Invalid veg value.' };
    updateData.is_veg = raw.is_veg;
  }
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/tests/unit/actions/menuVeg.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/app/actions/adminActions.ts src/tests/unit/actions/menuVeg.test.ts
git commit -m "feat(menu): persist is_veg through admin menu actions"
```

---

### Task 2: Add the veg toggle to the dish form modal

**Files:**
- Modify: `src/components/admin/MenuItemFormModal.tsx:11-18,69-103,174-298`
- Test: `src/components/admin/MenuItemFormModal.test.tsx` (new)

**Interfaces:**
- Consumes: nothing new.
- Produces: `MenuFormState` gains `is_veg: boolean` (consumed by Task 3).

- [ ] **Step 1: Write the failing test**

Create `src/components/admin/MenuItemFormModal.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('@/app/actions/adminActions', () => ({ uploadDishImage: vi.fn() }));
vi.mock('@/lib/imageOptimization', () => ({ canOptimizeImageSrc: () => false }));

import MenuItemFormModal from '@/components/admin/MenuItemFormModal';

const categories = [{ id: 'c1', name: 'Starters', display_order: 1, is_active: true }];

function renderAdd() {
  const onSubmit = vi.fn().mockResolvedValue(true);
  render(
    <MenuItemFormModal
      isOpen
      mode="add"
      initialItem={null}
      categories={categories}
      onClose={() => {}}
      onSubmit={onSubmit}
      push={() => {}}
    />
  );
  return { onSubmit };
}

describe('MenuItemFormModal veg toggle', () => {
  it('defaults to vegetarian and reports is_veg:true on submit', async () => {
    const { onSubmit } = renderAdd();
    fireEvent.change(screen.getByLabelText(/dish name/i), { target: { value: 'Paneer' } });
    fireEvent.change(screen.getByLabelText(/price/i), { target: { value: '200' } });
    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: 'c1' } });
    fireEvent.change(screen.getByLabelText(/image \(upload or url\)/i), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /create dish/i }));
    const arg = await onSubmit.mock.calls[0][0];
    expect(arg.is_veg).toBe(true);
  });

  it('flips to is_veg:false when the non-veg toggle is used', async () => {
    const { onSubmit } = renderAdd();
    fireEvent.click(screen.getByLabelText(/non-veg/i));
    fireEvent.change(screen.getByLabelText(/dish name/i), { target: { value: 'Chicken' } });
    fireEvent.change(screen.getByLabelText(/price/i), { target: { value: '300' } });
    fireEvent.change(screen.getByLabelText(/category/i), { target: { value: 'c1' } });
    fireEvent.change(screen.getByLabelText(/image \(upload or url\)/i), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: /create dish/i }));
    const arg = await onSubmit.mock.calls[0][0];
    expect(arg.is_veg).toBe(false);
  });
});
```

> Note: the image `required` input blocks submit when empty in real browsers/jest-dom. If `jsdom` blocks submission, set the image field to a valid URL (`https://example.com/x.png`) instead of `''`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/admin/MenuItemFormModal.test.tsx`
Expected: FAIL — `arg.is_veg` is `undefined`; the non-veg control does not exist.

- [ ] **Step 3: Implement the toggle**

In `MenuItemFormModal.tsx`:

1. Extend `MenuFormState` (line 11):
```ts
export type MenuFormState = {
  name: string;
  price: string;
  category: Category | '';
  category_id: string;
  image_url: string;
  is_available: boolean;
  is_veg: boolean;
};
```

2. Add `is_veg: true` to both the `useState` initializer (line 69) and the two branches of the hydration `useEffect` (lines 84 and 93). For the edit branch read `is_veg: initialItem.is_veg ?? true`.

3. Render the toggle just above the action buttons (after the image block, before `<div className="pt-4 flex gap-3">`):
```tsx
                <fieldset className="border-0 p-0">
                  <legend className="block text-xs font-bold text-slate-400 uppercase tracking-widest mb-2 px-1">
                    Food Type
                  </legend>
                  <div className="flex gap-3">
                    <button
                      type="button"
                      onClick={() => setFormData({ ...formData, is_veg: true })}
                      aria-pressed={formData.is_veg}
                      className={`flex-1 rounded-2xl py-3 text-sm font-bold border ${formData.is_veg ? 'bg-green-50 border-green-500 text-green-700' : 'bg-slate-50 border-slate-200 text-slate-400'}`}
                    >
                      Veg
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormData({ ...formData, is_veg: false })}
                      aria-pressed={!formData.is_veg}
                      aria-label="Non-veg"
                      className={`flex-1 rounded-2xl py-3 text-sm font-bold border ${!formData.is_veg ? 'bg-amber-50 border-amber-600 text-amber-800' : 'bg-slate-50 border-slate-200 text-slate-400'}`}
                    >
                      Non-Veg
                    </button>
                  </div>
                </fieldset>
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/components/admin/MenuItemFormModal.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/admin/MenuItemFormModal.tsx src/components/admin/MenuItemFormModal.test.tsx
git commit -m "feat(menu): add veg/non-veg toggle to dish form"
```

---

### Task 3: Wire the modal value into the menu client

**Files:**
- Modify: `src/components/admin/MenuManagementClient.tsx:200-264`
- Test: `src/components/admin/MenuManagementClient.test.tsx` (append)

**Interfaces:**
- Consumes: `MenuFormState.is_veg` (Task 2); `addMenuItem`/`updateMenuItem` accepting `is_veg` (Task 1).

- [ ] **Step 1: Write the failing test**

Append to `src/components/admin/MenuManagementClient.test.tsx`:

```tsx
import { vi } from 'vitest';
// ...keep the file's existing imports/mocks at the top; add these:
// vi.mock('@/app/actions/adminActions', () => ({ addMenuItem: vi.fn().mockResolvedValue({ success: true, data: { id: 'x' } }) }));

it('shows a non-veg mark on a non-veg dish card', () => {
  render(
    <MenuManagementClient
      initialItems={[
        { id: '1', name: 'Chicken Curry', price: 300, category: 'Main Course', tags: [], is_available: true, is_veg: false },
      ]}
      categories={[{ id: 'c1', name: 'Main Course', display_order: 1, is_active: true }]}
    />
  );
  expect(screen.getByTestId('admin-veg-mark')).toHaveAttribute('data-veg', 'false');
});
```

> The file already mocks `adminActions` and `ToastProvider`; reuse those mocks. If `ToastProvider` is not mocked yet, wrap `render` in it or add the mock.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/admin/MenuManagementClient.test.tsx`
Expected: FAIL — no `admin-veg-mark` testid exists.

- [ ] **Step 3: Implement**

1. In `handleSubmit`, add-flow object (line 207) — add `is_veg: formData.is_veg,` after `is_available`.
2. In the edit branch, extend the `updates` local type with `is_veg?: boolean;` and add:
```ts
      if (formData.is_veg !== selectedItem.is_veg) updates.is_veg = formData.is_veg;
```
3. In the dish card header (near the `is_available` badge, ~line 502), render a small mark:
```tsx
                          <span
                            data-testid="admin-veg-mark"
                            data-veg={item.is_veg === false ? 'false' : 'true'}
                            className={`mr-2 inline-block h-3 w-3 rounded-sm border align-middle ${item.is_veg === false ? 'border-amber-800' : 'border-green-600'}`}
                            aria-label={item.is_veg === false ? 'Non-veg' : 'Veg'}
                          />
```
Place it inside the existing `<div className="flex items-center gap-2 mb-4">` badge row before the In Stock/Hidden badge.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/components/admin/MenuManagementClient.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/admin/MenuManagementClient.tsx src/components/admin/MenuManagementClient.test.tsx
git commit -m "feat(menu): pass is_veg from modal and show mark on admin cards"
```

---

### Task 4: FSSAI mark in `MenuItemCard` (green circle-in-square / brown triangle-in-square)

**Files:**
- Modify: `src/components/MenuItemCard.tsx:27,50-60`
- Modify: `src/components/MenuItemCard.test.tsx:97-150` (T-036)

**Interfaces:**
- Produces: the card exposes `<div data-testid="veg-mark" data-veg="true|false">` for tests.

- [ ] **Step 1: Update the failing test**

Replace the T-036 tests in `src/components/MenuItemCard.test.tsx` (lines 97-150) with assertions on the new mark:

```tsx
  it('T-036: renders a brown triangle mark for non-veg (is_veg: false)', () => {
    const { container } = render(
      <MenuItemCard item={{ ...mockItem, name: 'Chicken Tikka', is_veg: false }} quantity={0} onAdd={() => {}} onRemove={() => {}} />
    );
    const mark = container.querySelector('[data-testid="veg-mark"]');
    expect(mark).toHaveAttribute('data-veg', 'false');
    expect(container.querySelector('.border-amber-800')).toBeInTheDocument();
    expect(container.querySelector('.border-green-600')).not.toBeInTheDocument();
  });

  it('T-036: renders a green circle mark for veg and for missing is_veg', () => {
    const { container: veg } = render(
      <MenuItemCard item={{ ...mockItem, name: 'Paneer Tikka', is_veg: true }} quantity={0} onAdd={() => {}} onRemove={() => {}} />
    );
    expect(veg.querySelector('[data-testid="veg-mark"]')).toHaveAttribute('data-veg', 'true');
    expect(veg.querySelector('.border-green-600')).toBeInTheDocument();

    const { container: legacy } = render(
      <MenuItemCard item={{ ...mockItem, name: 'Roti', is_veg: undefined }} quantity={0} onAdd={() => {}} onRemove={() => {}} />
    );
    expect(legacy.querySelector('[data-testid="veg-mark"]')).toHaveAttribute('data-veg', 'true');
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/MenuItemCard.test.tsx`
Expected: FAIL — no `[data-testid="veg-mark"]`; `.border-amber-800` absent.

- [ ] **Step 3: Implement the mark**

In `MenuItemCard.tsx`, replace the veg dot `div` (lines 52-54) with:

```tsx
          <div
            data-testid="veg-mark"
            data-veg={isVeg ? 'true' : 'false'}
            className={`mt-1.5 w-3.5 h-3.5 rounded-sm border-[1.5px] ${isVeg ? 'border-green-600' : 'border-amber-800'} flex items-center justify-center shrink-0`}
            aria-label={isVeg ? 'Vegetarian' : 'Non-vegetarian'}
          >
            {isVeg ? (
              <div className="w-1.5 h-1.5 rounded-full bg-green-600" />
            ) : (
              <div className="w-0 h-0 border-l-[3.5px] border-r-[3.5px] border-b-[6px] border-l-transparent border-r-transparent border-b-amber-800" />
            )}
          </div>
```

Leave line 27 (`const isVeg = item.is_veg ?? true;`) unchanged — undefined stays veg.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/components/MenuItemCard.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/MenuItemCard.tsx src/components/MenuItemCard.test.tsx
git commit -m "feat(menu): FSSAI veg/non-veg mark (circle-in-square / triangle-in-square)"
```

---

### Task 5: "Veg only" filter (pure helper + page state + pill)

**Files:**
- Create: `src/lib/menuFilter.ts`
- Test: `src/tests/unit/lib/menuFilter.test.ts` (new)
- Modify: `src/app/page.tsx:3,19-101`
- Modify: `src/components/MenuView.tsx:1-62`
- Modify: `src/tests/unit/components/MenuView.test.tsx`

**Interfaces:**
- Produces: `filterVegItems<T extends { is_veg?: boolean }>(items: T[], vegOnly: boolean): T[]`
- Produces: `MenuView` new props `vegOnly: boolean` and `onToggleVegOnly: () => void`.

- [ ] **Step 1: Write the failing tests**

Create `src/tests/unit/lib/menuFilter.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { filterVegItems } from '@/lib/menuFilter';

const items = [
  { id: 'a', is_veg: true },
  { id: 'b', is_veg: false },
  { id: 'c', is_veg: undefined },
];

describe('filterVegItems', () => {
  it('returns all items when vegOnly is false', () => {
    expect(filterVegItems(items, false)).toHaveLength(3);
  });
  it('keeps veg and unset items, drops non-veg', () => {
    const out = filterVegItems(items, true).map((i) => i.id);
    expect(out).toEqual(['a', 'c']);
  });
});
```

Append to `src/tests/unit/components/MenuView.test.tsx`:

```tsx
  it('renders a Veg only pill reflecting state and reports toggles', () => {
    const onToggleVegOnly = vi.fn();
    render(<MenuView {...base} vegOnly={false} onToggleVegOnly={onToggleVegOnly} onSelectCategory={() => {}} />);
    const pill = screen.getByRole('button', { name: /veg only/i });
    expect(pill).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(pill);
    expect(onToggleVegOnly).toHaveBeenCalled();
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/tests/unit/lib/menuFilter.test.ts src/tests/unit/components/MenuView.test.tsx`
Expected: FAIL — module missing; `MenuView` ignores pill props.

- [ ] **Step 3: Implement**

Create `src/lib/menuFilter.ts`:
```ts
export function filterVegItems<T extends { is_veg?: boolean }>(items: T[], vegOnly: boolean): T[] {
  return vegOnly ? items.filter((item) => item.is_veg !== false) : items;
}
```

In `src/components/MenuView.tsx`: add `vegOnly: boolean;` and `onToggleVegOnly: () => void;` to `MenuViewProps` and destructure them. Render the pill above the grid (inside the right column, before the loading/grid block):
```tsx
          <div className="mb-4 flex justify-end">
            <button
              type="button"
              onClick={onToggleVegOnly}
              aria-pressed={vegOnly}
              className={`inline-flex items-center gap-2 rounded-store-pill px-4 py-2 text-[11px] font-bold uppercase tracking-wider border transition-colors ${vegOnly ? 'bg-green-600 border-green-600 text-white' : 'bg-white border-store-muted/20 text-store-ink'}`}
            >
              <span className="inline-block h-2.5 w-2.5 rounded-sm border border-current" />
              Veg only
            </button>
          </div>
```

In `src/app/page.tsx`:
- Add `useMemo` to the React import.
- Import `filterVegItems` from `@/lib/menuFilter`.
- Add state + derived list:
```ts
  const [vegOnly, setVegOnly] = useState(false);
  const visibleItems = useMemo(() => filterVegItems(menuItems, vegOnly), [menuItems, vegOnly]);
```
- Replace `items={menuItems}` on both `HomeFeed` and `MenuView` with `items={visibleItems}`.
- Pass `vegOnly={vegOnly}` and `onToggleVegOnly={() => setVegOnly((v) => !v)}` to `MenuView` only.

> Note: the cart is independent state (`useCart`), so hiding a dish via the filter never removes it from the cart — checkout still works.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/tests/unit/lib/menuFilter.test.ts src/tests/unit/components/MenuView.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/menuFilter.ts src/tests/unit/lib/menuFilter.test.ts src/app/page.tsx src/components/MenuView.tsx src/tests/unit/components/MenuView.test.tsx
git commit -m "feat(menu): client-side Veg only filter toggle"
```

---

### Task 6: Document veg intent in the template seed

**Files:**
- Modify: `supabase/seed.sql:14-21`

**Interfaces:** none.

- [ ] **Step 1: Update the seed**

Change the menu insert to include the `is_veg` column explicitly (all template dishes are veg, which matches today's `DEFAULT true` behaviour but makes intent explicit):

```sql
INSERT INTO public.menu_items (id, category_id, name, description, price, is_available, is_veg)
VALUES
  ('d0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'Crispy Corn', 'Sweet corn tossed with herbs and mild spices', 160, true, true),
  ('d0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', 'Paneer Tikka', 'Char-grilled cottage cheese cubes with peppers', 220, true, true),
  ('d0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000002', 'Dal Makhani', 'Slow-cooked black lentils with butter and cream', 240, true, true),
  ('d0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000002', 'Veg Biryani', 'Aromatic basmati rice cooked with garden vegetables', 260, true, true),
  ('d0000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000003', 'Fresh Lime Soda', 'Refreshing lime drink sweet and salted', 80, true, true),
  ('d0000000-0000-4000-8000-000000000006', 'c0000000-0000-4000-8000-000000000004', 'Gulab Jamun', 'Warm milk dumplings soaked in cardamom syrup', 100, true, true)
ON CONFLICT (id) DO NOTHING;
```

- [ ] **Step 2: Verify template-drift gate stays green**

Run: `npx vitest run src/tests/unit/template-drift.test.ts`
Expected: PASS (no forbidden literal introduced).

- [ ] **Step 3: Commit**

```bash
git add supabase/seed.sql
git commit -m "chore(seed): set is_veg explicitly on template dishes"
```

---

## Self-Review

**Spec coverage (Part B):**
- "Single boolean `is_veg` per menu item" → already exists; surfaced via Tasks 1–3. ✅
- "Customer menu shows the FSSAI mark on every dish card" → Task 4 (green circle-in-square / brown triangle-in-square). ✅
- "'Veg only' pill toggle filters client-side, no reload" → Task 5. ✅
- "Admin menu editor gets the per-dish toggle" → Tasks 2–3. ✅
- "No category hierarchy" → nothing added. ✅
- "Unset state has defined behavior" → `is_veg ?? true` (veg) preserved, tested Task 4. ✅
- "Dish already in cart but hidden by filter still checks out" → cart isolation unchanged (Task 5 note). ✅
- "Flag survives menu CRUD and clone flow (restaurant-neutral)" → Tasks 1, 6; no restaurant values introduced. ✅

**Type consistency:** `MenuFormState.is_veg: boolean` (Task 2) is read in Task 3; `addMenuItem`/`updateMenuItem` `is_veg?: boolean` (Task 1) match Task 3's `updates.is_veg`. `filterVegItems` generic signature matches `MenuItem`'s `is_veg?: boolean`.

---

## Verification Criteria (for a `/goal` session)

Success is **behavioral**, not build-green. Each row is a business rule from Spec Part B and the test that proves it. A `/goal` session is done only when every row passes.

| # | Business rule (spec) | Proving test | Command |
|---|----------------------|--------------|---------|
| B1 | A non-veg dish shows the brown triangle mark; veg **and unset** show the green circle mark | `src/components/MenuItemCard.test.tsx` (T-036) | `npx vitest run src/components/MenuItemCard.test.tsx` |
| B2 | "Veg only" keeps veg **and unset** dishes, drops non-veg — no reload, client-side | `src/tests/unit/lib/menuFilter.test.ts` | `npx vitest run src/tests/unit/lib/menuFilter.test.ts` |
| B3 | A dish already in the cart but hidden by the "Veg only" filter still checks out | `src/tests/unit/vegFilterCartIsolation.test.tsx` (Task 7) | `npx vitest run src/tests/unit/vegFilterCartIsolation.test.tsx` |
| B4 | An admin can mark a dish non-veg on create and edit, and it persists | `src/tests/unit/actions/menuVeg.test.ts` | `npx vitest run src/tests/unit/actions/menuVeg.test.ts` |
| B5 | The flag is restaurant-neutral (no brand/coords leaked) | `src/tests/unit/template-drift.test.ts` | `npx vitest run src/tests/unit/template-drift.test.ts` |

`/goal` successCriteria (paste-ready):

> Menu shows the correct FSSAI veg/non-veg mark on every dish; a "Veg only" toggle filters the menu client-side without reload; a non-veg dish already in the cart still checks out while filtered; admins can set the flag on create/edit and it persists; TEMPLATE-DRIFT stays green. Proven by tests B1-B5 passing.

---

### Task 7: Behavioral verification — cart survives the veg filter

**Files:**
- Test: `src/tests/unit/vegFilterCartIsolation.test.tsx` (new)

**Interfaces:**
- Consumes: `useCart` (`addToCart`, `items`, `totalPrice`), `filterVegItems`.

- [ ] **Step 1: Write the failing test**

Create `src/tests/unit/vegFilterCartIsolation.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useCart } from '@/hooks/useCart';
import { filterVegItems } from '@/lib/menuFilter';
import type { MenuItem } from '@/types/menu';

const nonVeg: MenuItem = {
  id: 'dish-nonveg', name: 'Chicken Tikka', price: 300, category: 'Starters',
  tags: [], is_available: true, is_veg: false,
};
const veg: MenuItem = {
  id: 'dish-veg', name: 'Paneer Tikka', price: 220, category: 'Starters',
  tags: [], is_available: true, is_veg: true,
};

describe('Veg-only filter does not disturb the cart', () => {
  it('a non-veg dish hidden by the filter is still in the cart and still costs money', () => {
    const { result } = renderHook(() => useCart());

    act(() => { result.current.addToCart(nonVeg); });
    expect(result.current.totalPrice).toBe(300);

    // Customer now turns on "Veg only" — the dish disappears from the menu...
    const visible = filterVegItems([nonVeg, veg], true);
    expect(visible.map((i) => i.id)).toEqual(['dish-veg']);

    // ...but the cart is unchanged.
    expect(result.current.items.map((i) => i.id)).toEqual(['dish-nonveg']);
    expect(result.current.totalPrice).toBe(300);
  });
});
```

- [ ] **Step 2: Run test to verify it passes**

Run: `npx vitest run src/tests/unit/vegFilterCartIsolation.test.tsx`
Expected: PASS (this proves the existing cart-isolation invariant holds — if it ever fails, the spec acceptance "dish already in cart but hidden by filter still checks out" is broken).

- [ ] **Step 3: Commit**

```bash
git add src/tests/unit/vegFilterCartIsolation.test.tsx
git commit -m "test(menu): veg-only filter leaves the cart untouched (B3)"
```

---

## Goal Runner — Aggregate Command

```bash
npm run lint && npx vitest run \
  src/components/MenuItemCard.test.tsx \
  src/tests/unit/lib/menuFilter.test.ts \
  src/tests/unit/vegFilterCartIsolation.test.tsx \
  src/tests/unit/actions/menuVeg.test.ts \
  src/tests/unit/template-drift.test.ts
```
