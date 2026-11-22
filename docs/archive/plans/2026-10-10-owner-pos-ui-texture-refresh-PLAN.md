# Owner POS — UI Texture Refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the owner POS premium texture — real card surfaces, soft elevation, calm motion — without a color reskin or logic change.

**Architecture:** One CSS surface system (`.glass-card` + 3-tier elevation tokens) defined once in `globals.css`; 15 existing `.glass-card` usages in JSX light up automatically. Then small class-level polish: calmer active pill in the admin layout, tap-scale on POS action buttons. All edits are class-string or CSS-level — zero DOM/JSX structure changes, zero logic changes.

**Tech Stack:** Tailwind CSS v4 (CSS-first, no config file), plain CSS custom properties, Vitest, Playwright.

**Spec:** `todo.md` § "Owner POS — UI Texture Refresh". This plan supersedes the inline checklist.

## Re-grounded current state (2026-10-10)

Parts of the original 8-step plan already landed via commits — the plan below covers ONLY what remains:

| Original step | State | Evidence |
|---|---|---|
| 1. Define `glass-card` + tokens | **NOT done** | `rg 'glass-card' src/app/globals.css` → no match; 15 JSX references render with no surface |
| 2. Apply surface/elevation to cards | Folds into Task 1 | `glass-card` class already present on all 15 card elements |
| 3. Calm section headers/page title | **Done** | `92bcb32`, `29ad676` (headers now `font-semibold uppercase tracking-[0.08em]`) |
| 4. Calm badge/status/table-header type | **Done** | `3502b3d`, `29ad676`, `92bcb32` (pattern: `font-black`→`font-semibold`, `tracking-widest`→`tracking-wide`, caps kept) |
| 5. Sidebar/header active pill | **NOT done** | `src/app/admin/layout.tsx:413-416` — nav item `font-bold` + `shadow-xl shadow-primary/20` |
| 6. Hover-lift + tap-scale | **NOT done** | Action buttons only have `transition-colors`; hover-lift arrives with Task 1 CSS |
| 7. Normalize radius | Folds into Task 1 | Tokens `--radius-card`/`--radius-ctl` defined in CSS; JSX already uses `rounded-2xl` (cards) / `rounded-xl` (controls) consistently enough to not touch |
| 8. Plus Jakarta Sans (optional) | **NOT done** | `--font-body: var(--font-jakarta)` token exists (`globals.css:51`), loaded but unreferenced (`src/app/layout.tsx:17-20`) |

Heavy `font-black tracking-widest` shouters remain only in **non-plan** files (`MenuManagementClient`, `OfferManager`, `CancelledOrdersClient`, form labels) — out of scope for the owner POS.

## Global Constraints

- **Palette is frozen**: primary rose `#E11D48`, all status badge colors, accents — never edited.
- **`.glass-card` class name is frozen**: E2E locators depend on it (`src/tests/e2e/batch-posthoc-merge.spec.ts:253`, `search-offline-fixes.spec.ts:172-198`, `w2-w5-manual-verification.spec.ts:365`).
- **DOM structure is frozen**: no element adds/removals, no text content changes.
- **Never remove `uppercase` from any element.** Playwright text locators match `innerText`, which reflects CSS `text-transform: uppercase`; today all button/label text renders uppercase in-browser, so dropping the class would flip `getByText('OUT FOR DELIVERY')`-style matches to lowercase and break E2E. Weight/tracking only.
- **No logic, data flow, server actions, polling changes.**
- Light theme only (`.glass-card` uses `--color-surface`; the `--color-z-*` dark tokens are other surfaces — do not wire them in here).
- Server Actions return `{ success, error? }` — irrelevant here, no TS files touched except test.
- TypeScript strict — the guard test uses no `any`.

## Verification Criteria (objective pass/fail — run these, trust results)

A fresh session executes tasks with zero context and verifies each with the criteria below. All are exit-code or string-scoped — no subjective judgment needed except the two visual checks explicitly marked [visual].

| # | Check | Command | Pass condition |
|---|---|---|---|
| V1 | Guard test green | `npx vitest run src/tests/unit/design/surface-tokens.test.ts` | exit 0 (5 tests pass) — proves `.glass-card` + tokens are defined |
| V2 | `.glass-card` defined exactly once | `rg -c "^\s*\.glass-card\s*\{" src/app/globals.css` | output `1` (never "referenced but undefined" again) |
| V3 | Touched-file lint | `npm run lint` | exit 0 |
| V4 | Touched-file unit tests | `npx vitest run src/components/owner/RiderPayoutsPanel.test.tsx src/tests/unit/components/OrderCard.test.tsx src/tests/unit/components/owner/OwnerDashboardClient.test.tsx src/tests/unit/components/AdminLayout.test.tsx` | exit 0 |
| V5 | Tap-scale landed in POS buttons | `rg -c "btn-press" src/components/owner/OrderCard.tsx` | output `6` |
| V6 | Smoke E2E (glass-card locators) | `npm run test:e2e:smoke` | 15 passed, 0 failed |
| V7 | Build | `npm run build` | exit 0 |
| V8 | Full gate (pre-commit) | `npm run lint && npm run test && npm run build` | exit 0 |
| V9 | No palette drift | `git diff` of touched files | no added/edited hex color values or `text-{roseyellow}` color classes in components; CSS additions use `--color-surface`/`--shadow-elev-*` vars only |
| V10 | DOM untouched | `git diff` of touched files | only `className` string changes in TSX; no added/removed elements, no text content changes, no `uppercase` removals (`rg -n "uppercase" src/components/owner/OrderCard.tsx` count unchanged vs base) |
| V11 | Card surface renders | [visual] `/admin/orders` in dev | order cards show white rounded surface + soft shadow on grey canvas; hover lifts 2px, ~200ms |
| V12 | Heading font (only if Task 4 done) | [visual] `/admin/orders`, `/admin/reports` | `h1` renders in Plus Jakarta Sans, no FOUC/layout shift |

**Done = V1–V10 all pass on the touched files + V11 [visual] confirmed. Then tick the todo.md checklist per Task 5 Step 5.**

---

### Task 1: Surface system — `.glass-card` definition + elevation tokens + guard test

**Files:**
- Modify: `src/app/globals.css` (append after `.btn-strong` block, line ~159)
- Create: `src/tests/unit/design/surface-tokens.test.ts`

**Interfaces:**
- Consumes: existing `--color-surface: #ffffff` token (`globals.css:15`)
- Produces: `.glass-card`, `.btn-press` CSS classes (Task 3 consumes `.btn-press`); `--shadow-elev-1/2/3`, `--radius-card`, `--radius-ctl` custom properties (available app-wide)

Only one CSS surface system for the whole scope: cards get background + radius + 2-tier resting shadow, elevating to tier 3 on hover with a 2px lift. Controls (buttons) get a tap-scale utility used in Task 3.

- [ ] **Step 1: Write the failing guard test**

Create `src/tests/unit/design/surface-tokens.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve('src/app/globals.css'), 'utf8');

describe('surface tokens — glass-card contract', () => {
  it('defines .glass-card (referenced by 15 JSX elements / E2E locators)', () => {
    expect(css).toMatch(/\.glass-card\s*\{/);
  });

  it('declares the 3-tier elevation shadow tokens', () => {
    expect(css).toContain('--shadow-elev-1:');
    expect(css).toContain('--shadow-elev-2:');
    expect(css).toContain('--shadow-elev-3:');
  });

  it('gives .glass-card a resting elev-2 shadow, white surface, card radius', () => {
    const block = css.match(/\.glass-card\s*\{[^}]*\}/)?.[0] ?? '';
    expect(block).toContain('--shadow-elev-2');
    expect(block).toContain('--color-surface');
    expect(block).toContain('--radius-card');
  });

  it('keeps hover lift subtle: elev-3 + translateY(-2px)', () => {
    const hover = css.match(/\.glass-card:hover\s*\{[^}]*\}/)?.[0] ?? '';
    expect(hover).toContain('--shadow-elev-3');
    expect(hover).toContain('translateY(-2px)');
  });

  it('defines the control radius token', () => {
    expect(css).toContain('--radius-ctl:');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/design/surface-tokens.test.ts`
Expected: FAIL — `.glass-card` regex does not match (rule does not exist yet).

- [ ] **Step 3: Add the CSS**

Append to the end of `src/app/globals.css` (after the `.btn-strong` block):

```css
/* --- OWNER POS SURFACE SYSTEM --- */
/* Elevation: soft layered shadows replace hard borders (org todo.md texture refresh).
   Keep .glass-card class name — E2E locators depend on it. */
:root {
  --shadow-elev-1: 0 1px 2px rgb(0 0 0 / 0.04), 0 1px 1px rgb(0 0 0 / 0.03);
  --shadow-elev-2: 0 4px 12px -2px rgb(0 0 0 / 0.06), 0 2px 4px -2px rgb(0 0 0 / 0.04);
  --shadow-elev-3: 0 12px 32px -8px rgb(0 0 0 / 0.10), 0 4px 8px -4px rgb(0 0 0 / 0.05);
  --radius-card: 1.25rem;
  --radius-ctl: 0.75rem;
}

.glass-card {
  background: var(--color-surface);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-elev-2);
  transition: box-shadow 0.2s ease-out, transform 0.2s ease-out;
}

.glass-card:hover {
  box-shadow: var(--shadow-elev-3);
  transform: translateY(-2px);
}

/* Tap feedback for POS action buttons (consumed in Task 3) */
.btn-press {
  transition: transform 0.2s ease-out, background-color 0.2s ease-out, color 0.2s ease-out;
}
.btn-press:active {
  transform: scale(0.98);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/tests/unit/design/surface-tokens.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Tier-1 gate**

Run: `npm run lint; npx vitest run src/components/owner/RiderPayoutsPanel.test.tsx src/tests/unit/components/OrderCard.test.tsx src/tests/unit/components/owner/OwnerDashboardClient.test.tsx src/tests/unit/components/AdminLayout.test.tsx`
Expected: lint clean; all tests PASS.

- [ ] **Step 6: Visual sanity in dev**

Run: `npm run dev` → open `/admin/orders` (login as owner test account).
Expected: order cards now show a white rounded surface with a soft shadow on the `#F8F9FA` canvas; hovering a card lifts it 2px with a deeper shadow.

- [ ] **Step 7: Commit**

```bash
git add src/app/globals.css src/tests/unit/design/surface-tokens.test.ts
git commit -m "style(owner): define glass-card surface + elevation tokens (fixes 43x undefined class)"
```

---

### Task 2: Admin layout — calmer active pill and nav weight

**Files:**
- Modify: `src/app/admin/layout.tsx:413-416` (nav `<Link>` classes), `src/app/admin/layout.tsx:439` (logout button)

**Interfaces:**
- Consumes: nothing new
- Produces: no exported changes; `AdminLayout.test.tsx` asserts only data-testids and bell behavior (verified — no className assertions), so class edits are safe

Only type-*weight* and shadow soften. Colors, caps, radius, borders (they are already 1px hairlines) stay.

- [ ] **Step 1: Soften the active nav pill**

In `src/app/admin/layout.tsx`, replace (lines 413-416):

```tsx
className={`flex items-center group gap-3 px-4 py-3.5 rounded-2xl font-bold transition-all relative ${isActive
    ? 'bg-primary text-white shadow-xl shadow-primary/20'
    : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900 group'
  }`}
```

with:

```tsx
className={`flex items-center group gap-3 px-4 py-3.5 rounded-2xl font-semibold transition-all relative active:scale-[0.98] ${isActive
    ? 'bg-primary text-white shadow-md shadow-primary/25'
    : 'text-slate-500 hover:bg-slate-50 hover:text-slate-900 group'
  }`}
```

- [ ] **Step 2: Calm the logout button weight**

In `src/app/admin/layout.tsx:439`, replace `font-bold` with `font-semibold`:

```tsx
className="w-full flex items-center gap-3 px-4 py-3.5 rounded-2xl font-semibold text-red-500 hover:bg-red-50 transition-all border border-transparent hover:border-red-100"
```

(Red stays — it is the existing destructive color, not a palette change.)

- [ ] **Step 3: Tier-1 gate**

Run: `npm run lint; npx vitest run src/tests/unit/components/AdminLayout.test.tsx`
Expected: lint clean; tests PASS.

- [ ] **Step 4: Commit**

```bash
git add src/app/admin/layout.tsx
git commit -m "style(admin): soften sidebar active pill + nav/logout weight"
```

---

### Task 3: POS action buttons — tap-scale press feedback

**Files:**
- Modify: `src/components/owner/OrderCard.tsx:349`, `357`, `369`, `384`, `397`, `410` (six action buttons)

**Interfaces:**
- Consumes: `.btn-press` from Task 1

Add the class to every primary/secondary action button by swapping its existing transition class. Six exact edits — after each, the string `transition-colors` on that button is replaced by `btn-press` (button 2 already uses `transition-all` — swap it too):

| Line | Replace (substring) | With |
|---|---|---|
| 349 Accept | `rounded-xl text-[10px] font-semibold uppercase tracking-wide transition-colors"` | `rounded-xl text-[10px] font-semibold uppercase tracking-wide btn-press"` |
| 357 Food Ready | `transition-all"` (this button only) | `btn-press"` |
| 369 Bill | `transition-colors disabled:opacity-50"` | `btn-press disabled:opacity-50"` |
| 384 Out for Delivery | `transition-colors disabled:opacity-40` | `btn-press disabled:opacity-40` |
| 397 Bill (OFD row) | `transition-colors disabled:opacity-50"` | `btn-press disabled:opacity-50"` |
| 410 Delivered | `transition-colors disabled:opacity-40` | `btn-press disabled:opacity-40` |

Leave the small `Book Rapido` (line 229), `Unbook` (line 248) and banner buttons untouched — micro-targets don't need press scaling.

- [ ] **Step 1: Apply the six class edits**

Follow the table above. Verify with `rg -n "btn-press" src/components/owner/OrderCard.tsx` → expect 6 matches.

- [ ] **Step 2: Tier-1 gate**

Run: `npm run lint; npx vitest run src/tests/unit/components/OrderCard.test.tsx src/tests/unit/components/order-card-earning-chip.test.tsx src/tests/unit/components/MergeBanner.test.tsx src/tests/unit/components/MergeAlertDashboard.test.tsx`
Expected: lint clean; tests PASS (none assert button classNames — verified).

- [ ] **Step 3: Commit**

```bash
git add src/components/owner/OrderCard.tsx
git commit -m "style(owner): tap-scale press feedback on POS action buttons"
```

---

### Task 4 (optional): Plus Jakarta Sans for display headings

**Files:**
- Modify: `src/components/owner/OwnerDashboardClient.tsx:376`, `src/components/admin/ReportsClient.tsx:135`

**Interfaces:**
- Consumes: Tailwind utility auto-generated from existing `--font-body: var(--font-jakarta)` theme token (`globals.css:51`)

Adds a `font-body` utility to the two page `<h1>`s for a warmer display face. Skip if it looks off against the reference screenshots — the token already exists so this is one class per heading.

- [ ] **Step 1: Apply the two edits**

`OwnerDashboardClient.tsx:376`:
```tsx
<h1 className="font-body text-3xl font-semibold tracking-tight text-slate-900">Owner Dashboard</h1>
```

`ReportsClient.tsx:135`:
```tsx
<h1 className="font-body text-2xl font-semibold text-slate-900 tracking-tight">Reports</h1>
```

- [ ] **Step 2: Tier-1 gate + commit**

Run: `npm run lint; npx vitest run src/tests/unit/components/OwnerDashboardClient.test.tsx src/tests/unit/components/owner/OwnerDashboardClient.test.tsx`
Expected: lint clean; tests PASS.

```bash
git add src/components/owner/OwnerDashboardClient.tsx src/components/admin/ReportsClient.tsx
git commit -m "style(owner): plus-jakarta display headings"
```

---

### Task 5: Verification gate (before marking the plan done)

**Files:** none modified.

- [ ] **Step 1: Tier 2 — build**

Run: `npm run build`
Expected: clean build, no type errors.

- [ ] **Step 2: E2E smoke — `.glass-card` locators**

Run: `npm run test:e2e:smoke`
Expected: 15/15 pass. If a `.glass-card` locator fails, STOP — revert and investigate; do not touch the specs.

- [ ] **Step 3: Tier 3 — full gate**

Run: `npm run lint && npm run test && npm run build`
Expected: all green.

- [ ] **Step 4: Visual check**

Reference vibe: soft minimalism / elevated flat. Compare `/admin/orders`, `/admin/reports`, `/admin/settlements` against the reference screenshots; confirm: white card surfaces stand out on the grey canvas, no new color values, no layout shifts, hover lift + tap feedback feel ~200ms.

- [ ] **Step 5: Update the tracker**

In `todo.md`: tick the executed items in the "Owner POS — UI Texture Refresh" checklist and link to this plan file.
