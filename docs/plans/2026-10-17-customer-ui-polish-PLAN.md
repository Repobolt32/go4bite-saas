# Customer UI Polish Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix four customer-surface visual defects — logo/heading overlap on Recent Orders, a redundant "Track Order" action + buried status on single-order tracking, oversized home hero typography, and a white strip above the dark hero — without changing behavior, palette, or the frozen `order-status-heading` test contract.

**Architecture:** Three surgical changes. (1) Introduce one shared header-clearance token (`.customer-header-offset` in `globals.css`) so absolute-header pages stop colliding with content instead of adding per-page `pt-*`. (2) Give `Header` an optional `rightSlot` so the tracking page can replace the generic "Track Order" pill with the live status; drop the redundant home `pt-20` so the dark hero sits flush under the header and the logo becomes white-on-dark. (3) Shrink the specific oversized values (hero clamp, bottom-sheet ETA/cancelled) rather than the shared type ramp — the ramp (`.customer-type`, 10% smaller) is kept as the single customer type strategy; raw `clamp()`/`text-[Npx]` literals are the real cause of "too big".

**Tech Stack:** Next.js App Router, React 19, Tailwind CSS v4 (CSS-first `@theme` in `src/app/globals.css`), framer-motion, lucide-react, Vitest + Testing Library (jsdom), Playwright.

## Global Constraints

- **Frozen test contract:** the element with `data-testid="order-status-heading"` must contain **only** the status text (e.g. `confirmed`, `out for delivery`, `cancelled`). Value is `order_status` with `_` → space, lower-cased. Unit test asserts exact equality (`toBe('confirmed')`); never add icons, prefixes, or wrapper text inside this element.
- **No behavior change:** no data-flow, server-action, or polling changes.
- **Palette frozen:** brand primary/accent unchanged; no color reskin. Only existing variants/tokens may be used.
- **Template rules:** no restaurant-specific values in code/migrations/tests. Brand name/tagline/assets stay env-driven via `NEXT_PUBLIC_RESTO_*` (`config/restaurant.ts`). The `TEMPLATE-DRIFT` gate (`src/tests/unit/template-drift.test.ts`) fails the suite on hardcoded `Gaya`, `919876543210`, `98765 43210`, `goodrest-claude` outside its allowlist — never introduce these literals.
- **Mobile-first:** must hold from ~320px through large desktop.
- **Keep DOM/text changes minimal** where test locators depend on them (do not relocate or rename locators other than the status element, which is moved intentionally and stays on the same `data-testid`).
- **Customer type ramp stays** (`.customer-type` in `globals.css:201-215`). Do not edit the ramp values, and do not touch `MenuItemCard.tsx` / `CategoryTabs.tsx` type literals — `src/tests/unit/design/customer-type-scale.test.ts` gates them.

---

## Verification Criteria (Behavioral)

Every criterion below renders a real component (or the real page) with **mocked inputs/hooks**, then asserts the **rendered DOM / className output**. None of these are satisfied by lint or a build exit code. `npm run lint` and `npm run build` are supporting gates only; the criteria are the behavioral assertions.

| # | Behavior under test | How it is exercised (mock → assert) | Pass condition |
|---|---------------------|-------------------------------------|----------------|
| **VC-1** | Recent Orders heading clears the header | Render `track/[phone]/page.tsx` with `getOrdersByPhone` mocked to one order | `<main>` className contains `customer-header-offset`; does **not** contain the token `p-6`; heading "Recent Orders" and the mocked order (`Rs 240`) render |
| **VC-2** | Shared clearance is tall enough to clear the header | Read `globals.css`, parse the `.customer-header-offset` padding | `padding-top` ≥ `5rem` |
| **VC-3** | Home hero is flush to the dark top with a light-on-dark logo | Render `page.tsx` (Home) with `useMenu`/`useCart`/`LiveOrderBanner` mocked | Logo element className contains `text-white`; `<main>` className does **not** contain `pt-20`; `<main>`'s first child is a `SECTION` (the hero) |
| **VC-4** | Header/content adapt per tab | Same render, click Menu then Cart tabs | Logo className contains `text-gray-900`; `<main>`'s first child className contains `customer-header-offset` |
| **VC-5** | Hero type is reduced and stops bypassing the ramp | Same Home render | `h1` className contains `clamp(1.75rem,6vw,4rem)` and does **not** contain `clamp(2.25rem,8vw,5.5rem)`; hero subtext className does **not** contain `18px` |
| **VC-6** | Header `rightSlot` replaces the redundant action | Render `Header` with and without `rightSlot` | Default: `getByLabelText('Track Order')` present. With slot: Track Order absent, slot content rendered |
| **VC-7** | Tracking status is surfaced in the header, not buried | Render `track/order/[id]/page.tsx` with `getOrderTrackingData` mocked (`order_status: 'confirmed'`) | `getByTestId('order-status-heading').textContent === 'confirmed'`; element is inside a `<header>` (`closest('header')` non-null); `queryByLabelText('Track Order')` is null |
| **VC-8** | Header status follows live status changes | Re-render the tracking page with `order_status: 'out for delivery'` | Header still shows exactly `out for delivery`, Track Order still absent |
| **VC-9** | Bottom-sheet ETA number is proportionate | Render `OrderTracker` with `initialStatus="out_for_delivery"`, `etaMinutesProp={14}` | Element with text `14` className contains `text-2xl`, not `text-4xl` |
| **VC-10** | Bottom-sheet cancelled heading is proportionate | Render `OrderTracker` with `initialStatus="cancelled"` | `ORDER CANCELLED` heading className contains `text-2xl`, not `text-3xl` |
| **VC-11** | Frozen E2E contract survives the relocation | `npm run test:e2e:smoke` | cod-happy-path (`delivered`), cod-cancel-window (`cancelled`), w2-w5 (`confirmed`/`out for delivery`), failure-path-sweep (live `preparing`/`ready`) all pass |
| **VC-12** | Visual acceptance (manual, 320/768/1440px) | Browser | No logo/heading overlap; no white strip above hero; white logo legible; no Track Order on tracking; sheet type proportionate |

VC-1…VC-10 are automated in the test files named in each task and run with `npx vitest run <file>`. VC-11 is the E2E smoke suite. VC-12 is the manual gate.

---

## File Structure

| File | Responsibility | Change |
|------|----------------|--------|
| `src/app/globals.css` | Tailwind v4 theme + customer type ramp | Add shared `.customer-header-offset` clearance token |
| `src/app/track/[phone]/page.tsx` | Recent Orders list | Apply shared clearance to `<main>` |
| `src/app/page.tsx` | Home tab shell (hero/menu/cart) | Remove `pt-20`; variant follows active tab; move InstallPrompt below Hero; clearance on menu/cart tabs |
| `src/components/Hero.tsx` | Home hero (headline/subtext/CTA) | Reduce oversized clamp + literals |
| `src/components/Header.tsx` | Shared absolute header | Add optional `rightSlot` to replace Track Order action |
| `src/app/track/order/[id]/page.tsx` | Single-order tracking | Pass live status as header `rightSlot`; drop status from floating chip |
| `src/components/OrderTracker.tsx` | Tracker sheet body (ETA, stepper, cancelled) | Shrink ETA + cancelled typography |
| `src/tests/unit/app/recent-orders-layout.test.tsx` | New behavioral test | VC-1, VC-2 |
| `src/tests/unit/app/homeShell.test.tsx` | Existing test (extend) | VC-3, VC-4, VC-5 |
| `src/tests/unit/components/Header.test.tsx` | New behavioral test | VC-6 |
| `src/tests/unit/app/track-order-page-layout.test.tsx` | Existing test (extend) | VC-7, VC-8 |
| `src/components/OrderTracker.test.tsx` | Existing test (extend) | VC-9, VC-10 |

**Out of scope:** admin/owner/rider surfaces, checkout, rider settlement, `TrackerSheet.tsx` geometry, the `.customer-type` ramp values, `MenuItemCard.tsx`, `CategoryTabs.tsx`.

---

### Task 1: Shared header-clearance token + Recent Orders overlap fix

**Files:**
- Modify: `src/app/globals.css` (append after the `.customer-type` block, currently ends at line 215)
- Modify: `src/app/track/[phone]/page.tsx:41`
- Test: `src/tests/unit/app/recent-orders-layout.test.tsx` (create)

**Interfaces:**
- Consumes: `getOrdersByPhone` from `@/app/actions/trackActions` (existing signature).
- Produces: CSS class `.customer-header-offset` (unlayered rule, so it wins over Tailwind's layered `padding-top` utilities). Later tasks reuse it on the home menu/cart tabs.

- [ ] **Step 1: Write the failing behavioral test (VC-1, VC-2)**

Create `src/tests/unit/app/recent-orders-layout.test.tsx`:

```tsx
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { Suspense } from 'react';
import type { ReactNode } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const mocks = vi.hoisted(() => ({ getOrdersByPhone: vi.fn() }));

vi.mock('@/app/actions/trackActions', () => ({
  getOrdersByPhone: mocks.getOrdersByPhone,
}));

vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: () =>
        ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) =>
          <div {...rest}>{children}</div>,
    },
  ),
  AnimatePresence: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: ReactNode; href?: string; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

import OrderListPage from '@/app/track/[phone]/page';

const order = {
  id: 'o-1',
  friendly_id: 'GO-1234',
  order_status: 'delivered',
  created_at: '2026-10-17T05:00:00Z',
  total_amount: 240,
  items: [{ name: 'Roll' }],
};

describe('recent orders list — header clearance', () => {
  beforeEach(() => {
    mocks.getOrdersByPhone.mockResolvedValue([order]);
  });

  it('renders the heading below the shared clearance and drops the bare p-6', async () => {
    await act(async () => {
      render(
        <Suspense fallback={<div>loading</div>}>
          <OrderListPage params={Promise.resolve({ phone: '9111100000' })} />
        </Suspense>,
      );
    });

    await screen.findByText('Recent Orders');
    const main = screen.getByRole('main');
    expect(main.className).toContain('customer-header-offset');
    expect(main.className).not.toContain('p-6');
    expect(await screen.findByText(/Rs 240/)).toBeInTheDocument();
  });

  it('defines a header clearance of at least 5rem', () => {
    const css = readFileSync(resolve('src/app/globals.css'), 'utf8');
    const match = css.match(/\.customer-header-offset\s*\{[^}]*padding-top:\s*([\d.]+)rem/s);
    expect(match).toBeTruthy();
    expect(Number(match![1])).toBeGreaterThanOrEqual(5);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/tests/unit/app/recent-orders-layout.test.tsx`
Expected: FAIL — `main.className` does not contain `customer-header-offset` and still contains `p-6`; `.customer-header-offset` not present in `globals.css`.

- [ ] **Step 3: Add the token to `globals.css`**

Append after the closing `}` of `.customer-type` (line 215):

```css

/* Single source of truth for vertical clearance below the absolute <Header>.
   Customer pages that render content directly under the header apply this
   class instead of ad-hoc pt-* utilities, so the logo can never collide with a
   heading. 6rem clears the tallest header state (desktop logo row + padding). */
.customer-header-offset {
  padding-top: 6rem;
}
```

- [ ] **Step 4: Apply it on the Recent Orders list page**

In `src/app/track/[phone]/page.tsx` change line 41 from:

```tsx
      <main className="flex-1 p-6 max-w-2xl mx-auto w-full">
```

to:

```tsx
      <main className="customer-header-offset flex-1 px-6 pb-6 max-w-2xl mx-auto w-full">
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npx vitest run src/tests/unit/app/recent-orders-layout.test.tsx`
Expected: PASS (2 tests).

- [ ] **Step 6: Regression — tracking layout unit unchanged**

Run: `npx vitest run src/tests/unit/app/track-order-page-layout.test.tsx`
Expected: PASS (1 test).

- [ ] **Step 7: Commit**

```bash
git add src/app/globals.css "src/app/track/[phone]/page.tsx" src/tests/unit/app/recent-orders-layout.test.tsx
git commit -m "fix(customer): shared header clearance fixes recent-orders logo overlap"
```

---

### Task 2: Home — hero flush to dark top, white logo, reduced hero type

**Files:**
- Modify: `src/app/page.tsx:51-90`
- Modify: `src/components/Hero.tsx:82,94,103`
- Test: `src/tests/unit/app/homeShell.test.tsx` (extend with VC-3, VC-4, VC-5)

**Interfaces:**
- Consumes: `.customer-header-offset` from Task 1.
- Produces: Home renders `<Header variant={activeTab === 'home' ? 'dark' : 'light'} />`; the hero is the first child of `<main>` on the home tab.

- [ ] **Step 1: Add the failing behavioral cases (VC-3, VC-4, VC-5)**

Append these two `it(...)` blocks inside the existing `describe('customer tab shell', …)` in `src/tests/unit/app/homeShell.test.tsx` (after line 70):

```tsx
  it('home tab: hero is flush under a light-on-dark logo and reduced headline', () => {
    render(<Home />);

    expect(screen.getByText('Resto').className).toContain('text-white');

    const main = screen.getByRole('main');
    expect(main.className).not.toContain('pt-20');
    expect(main.firstElementChild?.tagName).toBe('SECTION');

    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.className).toContain('clamp(1.75rem,6vw,4rem)');
    expect(h1.className).not.toContain('clamp(2.25rem,8vw,5.5rem)');

    const subtext = screen.getByText(/Loved by our customers/i);
    expect(subtext.className).not.toContain('18px');
  });

  it('menu and cart tabs: header goes dark-on-light and content clears the header', () => {
    render(<Home />);

    fireEvent.click(screen.getByRole('button', { name: /^menu$/i }));
    expect(screen.getByText('Resto').className).toContain('text-gray-900');
    expect(screen.getByRole('main').firstElementChild?.className).toContain('customer-header-offset');

    fireEvent.click(screen.getByRole('button', { name: /^cart$/i }));
    expect(screen.getByText('Resto').className).toContain('text-gray-900');
    expect(screen.getByRole('main').firstElementChild?.className).toContain('customer-header-offset');
  });
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/tests/unit/app/homeShell.test.tsx`
Expected: FAIL — logo has `text-gray-900` (not `text-white`), `<main>` className contains `pt-20`, and `h1` still contains the old clamp.

- [ ] **Step 3: Reduce the hero headline**

In `src/components/Hero.tsx` line 82, change:

```tsx
          <h1 className="text-[clamp(2.25rem,8vw,5.5rem)] font-extrabold text-white leading-[1.05] tracking-[-0.03em] mb-10 filter drop-shadow-sm">
```

to:

```tsx
          <h1 className="text-[clamp(1.75rem,6vw,4rem)] font-extrabold text-white leading-[1.05] tracking-[-0.03em] mb-10 filter drop-shadow-sm">
```

- [ ] **Step 4: Reduce the hero subtext (remove literal override)**

In `src/components/Hero.tsx` line 94, change:

```tsx
          <p className="text-base sm:text-lg md:text-[18px] text-zinc-400 mb-8 sm:mb-12 max-w-xl leading-[1.6] font-medium">
```

to:

```tsx
          <p className="text-base sm:text-lg text-zinc-400 mb-8 sm:mb-12 max-w-xl leading-[1.6] font-medium">
```

- [ ] **Step 5: Reduce the hero CTA**

In `src/components/Hero.tsx` line 103, change:

```tsx
              className="group relative px-7 py-4 sm:px-10 sm:py-5 text-white font-bold rounded-2xl flex items-center gap-3 transition-all duration-300 hover:scale-[1.02] active:scale-95 text-base sm:text-lg overflow-hidden"
```

to:

```tsx
              className="group relative px-6 py-3.5 sm:px-8 sm:py-4 text-white font-bold rounded-2xl flex items-center gap-3 transition-all duration-300 hover:scale-[1.02] active:scale-95 text-sm sm:text-base overflow-hidden"
```

- [ ] **Step 6: Restructure the home shell**

In `src/app/page.tsx`, replace lines 51-90 (the opening `<div>`, header, `main` and its three tab branches) so the file reads:

```tsx
    <div className="customer-type min-h-screen bg-store-bg pb-40">
      <LiveOrderBanner />
      <Header variant={activeTab === 'home' ? 'dark' : 'light'} />

      <main>
        {activeTab === 'home' && (
          <>
            <Hero onExplore={() => setActiveTab('menu')} />
            <InstallPrompt />
            <HomeFeed
              items={menuItems}
              loading={loading}
              getQuantity={getQuantity}
              onAdd={addToCart}
              onRemove={removeFromCart}
              onViewMenu={() => setActiveTab('menu')}
            />
          </>
        )}
        {activeTab === 'menu' && (
          <div className="customer-header-offset">
            <MenuView
              categories={categories}
              activeCategory={activeCategory}
              onSelectCategory={setActiveCategory}
              items={menuItems}
              loading={loading}
              getQuantity={getQuantity}
              onAdd={addToCart}
              onRemove={removeFromCart}
            />
          </div>
        )}
        {activeTab === 'cart' && (
          <div className="customer-header-offset">
            <CartView
              items={items}
              totalPrice={totalPrice}
              onRemove={removeFromCart}
              onBrowseMenu={() => setActiveTab('menu')}
            />
          </div>
        )}
      </main>
```

(The `<FloatingCart>` at former line 92, `<CustomerBottomNav>` at former line 94, and the closing `</div>` stay unchanged.)

- [ ] **Step 7: Run the test file (all cases) to verify pass**

Run: `npx vitest run src/tests/unit/app/homeShell.test.tsx`
Expected: PASS (6 tests) — the two new behavioral cases plus the four existing ones (Home default view, tab switch, checkout bar, hero CTA switch).

- [ ] **Step 8: Run lint + build (Tier 2 — Home restructure is behavioral)**

Run: `npm run lint; npm run build`
Expected: lint clean; build succeeds.

- [ ] **Step 9: Commit**

```bash
git add src/app/page.tsx src/components/Hero.tsx src/tests/unit/app/homeShell.test.tsx
git commit -m "fix(customer): flush dark hero under header, white logo, balanced hero type"
```

---

### Task 3: Tracking — drop redundant "Track Order", surface live status in the header

**Files:**
- Modify: `src/components/Header.tsx` (add `rightSlot` prop)
- Modify: `src/app/track/order/[id]/page.tsx:163` and `:174-182`
- Test: `src/tests/unit/components/Header.test.tsx` (create — VC-6)
- Test: `src/tests/unit/app/track-order-page-layout.test.tsx` (extend — VC-7, VC-8)

**Interfaces:**
- Consumes: `restaurant.name` from `config/restaurant.ts` (existing).
- Produces: `Header` accepts `rightSlot?: ReactNode`; when provided it replaces the default Track Order `<Link>`. `order-status-heading` now lives in the header slot, still rendering only `(order_status || 'created').replace(/_/g, ' ')`.

- [ ] **Step 1: Write the failing Header behavioral test (VC-6)**

Create `src/tests/unit/components/Header.test.tsx`:

```tsx
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';

vi.mock('framer-motion', () => ({
  motion: new Proxy(
    {},
    {
      get: () =>
        ({ children, ...rest }: { children?: ReactNode } & Record<string, unknown>) =>
          <div {...rest}>{children}</div>,
    },
  ),
}));

vi.mock('next/link', () => ({
  default: ({ children, href, className }: { children: ReactNode; href?: string; className?: string }) => (
    <a href={href} className={className}>{children}</a>
  ),
}));

vi.mock('../../../../config/restaurant', () => ({
  restaurant: { name: 'Resto' },
}));

import Header from '@/components/Header';

describe('Header', () => {
  it('renders the Track Order action by default', () => {
    render(<Header />);
    expect(screen.getByLabelText('Track Order')).toBeInTheDocument();
  });

  it('replaces the Track Order action with the provided right slot', () => {
    render(<Header rightSlot={<span data-testid="order-status-heading">out for delivery</span>} />);
    expect(screen.queryByLabelText('Track Order')).not.toBeInTheDocument();
    expect(screen.getByTestId('order-status-heading').textContent).toBe('out for delivery');
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/tests/unit/components/Header.test.tsx`
Expected: FAIL — the second test cannot find `order-status-heading` (prop not yet supported / slot not rendered).

- [ ] **Step 3: Add the `rightSlot` prop to `Header`**

In `src/components/Header.tsx`, replace lines 1-11 with:

```tsx
"use client";

import type { ReactNode } from 'react';
import { motion } from 'framer-motion';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { restaurant } from '../../config/restaurant';

export default function Header({
  variant = 'dark',
  rightSlot,
}: {
  variant?: 'dark' | 'light';
  rightSlot?: ReactNode;
}) {
  const isDark = variant === 'dark';
```

Then replace the Track Order block (lines 21-34) with:

```tsx
      {rightSlot ? (
        <div className="pointer-events-auto">{rightSlot}</div>
      ) : (
        <Link href="/track" className="pointer-events-auto">
          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.95 }}
            className={`flex items-center justify-center rounded-full transition-colors shadow-lg px-3 py-1.5 sm:px-4 sm:py-2 md:px-6 md:py-3 ${
              isDark ? 'bg-white text-gray-900' : 'bg-gray-900 text-white'
            }`}
            style={{ letterSpacing: "0.2px" }}
            aria-label="Track Order"
          >
            <Search size={18} className={isDark ? "text-gray-900" : "text-white"} aria-hidden="true" />
            <span className="text-[12px] sm:text-[13px] md:text-[14px] font-bold ml-2">Track Order</span>
          </motion.button>
        </Link>
      )}
```

- [ ] **Step 4: Run the Header test to verify it passes**

Run: `npx vitest run src/tests/unit/components/Header.test.tsx`
Expected: PASS (2 tests).

- [ ] **Step 5: Move the status into the header on the tracking page**

In `src/app/track/order/[id]/page.tsx`, replace line 163:

```tsx
      <Header variant="light" />
```

with:

```tsx
      <Header
        variant="light"
        rightSlot={
          <span
            data-testid="order-status-heading"
            className="whitespace-nowrap rounded-full border border-primary/10 bg-white/95 px-3 py-1 text-xs font-black text-primary uppercase tracking-widest shadow-md sm:text-sm"
          >
            {(order.order_status || 'created').replace(/_/g, ' ')}
          </span>
        }
      />
```

Then remove the status `<span>` from the floating chip. Replace lines 174-182:

```tsx
        <div className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-bento bg-white/95 px-5 py-4 shadow-lg">
          <h2 className="font-heading text-3xl sm:text-4xl font-bold text-gray-900 tracking-tight">{order.friendly_id}</h2>
          <span
            data-testid="order-status-heading"
            className="text-xs sm:text-sm font-black text-primary uppercase tracking-widest bg-primary/5 px-4 py-1 rounded-full border border-primary/10"
          >
            {(order.order_status || 'created').replace(/_/g, ' ')}
          </span>
        </div>
```

with:

```tsx
        <div className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-bento bg-white/95 px-5 py-4 shadow-lg">
          <h2 className="font-heading text-3xl sm:text-4xl font-bold text-gray-900 tracking-tight">{order.friendly_id}</h2>
        </div>
```

- [ ] **Step 6: Extend the tracking layout test (VC-7, VC-8)**

In `src/tests/unit/app/track-order-page-layout.test.tsx`, replace line 120:

```tsx
    expect(screen.getByTestId('order-status-heading').textContent).toBe('confirmed');
```

with:

```tsx
    const statusHeading = screen.getByTestId('order-status-heading');
    expect(statusHeading.textContent).toBe('confirmed');
    expect(statusHeading.closest('header')).not.toBeNull();
    expect(screen.queryByLabelText('Track Order')).not.toBeInTheDocument();
```

Then add a second test inside the same `describe(...)` block (after the closing of the first `it`, before the final `});`):

```tsx
  it('surfaces an updated status in the header without the Track Order action', async () => {
    mocks.getOrderTrackingData.mockResolvedValue({
      success: true,
      order: { ...baseOrder, order_status: 'out_for_delivery' },
      serverNow: new Date().toISOString(),
      riderLocation: null,
    });

    await act(async () => {
      render(<SingleOrderPage />);
    });

    const statusHeading = await screen.findByTestId('order-status-heading');
    expect(statusHeading.textContent).toBe('out for delivery');
    expect(statusHeading.closest('header')).not.toBeNull();
    expect(screen.queryByLabelText('Track Order')).not.toBeInTheDocument();
  });
```

- [ ] **Step 7: Run all three affected test files**

Run: `npx vitest run src/tests/unit/components/Header.test.tsx src/tests/unit/app/track-order-page-layout.test.tsx src/tests/unit/app/track-order-rate-limited.test.tsx`
Expected: all PASS (`track-order-rate-limited` mocks Header, stays green).

- [ ] **Step 8: Run lint**

Run: `npm run lint`
Expected: clean.

- [ ] **Step 9: Commit**

```bash
git add src/components/Header.tsx "src/app/track/order/[id]/page.tsx" src/tests/unit/components/Header.test.tsx src/tests/unit/app/track-order-page-layout.test.tsx
git commit -m "feat(customer): replace redundant Track Order with live status on tracking page"
```

---

### Task 4: Shrink bottom-sheet (tracker) typography

**Files:**
- Modify: `src/components/OrderTracker.tsx:358` (cancelled heading), `:483-492` (ETA box)
- Test: `src/components/OrderTracker.test.tsx` (extend — VC-9, VC-10)

**Interfaces:**
- Consumes: existing `OrderTracker` props (`initialStatus`, `etaMinutesProp`).
- Produces: no new API — visual sizes only.

- [ ] **Step 1: Add the failing behavioral cases (VC-9, VC-10)**

Append these two `it(...)` blocks inside the existing `describe('OrderTracker', …)` in `src/components/OrderTracker.test.tsx` (after line 305):

```tsx
  it('renders the ETA number at a proportionate size (not text-4xl)', () => {
    render(<OrderTracker orderId="123" initialStatus="out_for_delivery" etaMinutesProp={14} />);

    const eta = screen.getByText('14');
    expect(eta.className).toContain('text-2xl');
    expect(eta.className).not.toContain('text-4xl');
  });

  it('renders the cancelled heading at a proportionate size (not text-3xl)', () => {
    render(<OrderTracker orderId="123" initialStatus="cancelled" />);

    const heading = screen.getByText(/ORDER CANCELLED/i);
    expect(heading.className).toContain('text-2xl');
    expect(heading.className).not.toContain('text-3xl');
  });
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run src/components/OrderTracker.test.tsx`
Expected: FAIL — the ETA element className contains `text-4xl` and the cancelled heading contains `text-3xl`.

- [ ] **Step 3: Shrink the ETA number, its unit label, and icon**

In `src/components/OrderTracker.tsx`, change line 483:

```tsx
                <div className="w-14 h-14 bg-primary/10 text-primary rounded-2xl flex items-center justify-center shadow-inner">
                  <Clock size={28} />
                </div>
```

to:

```tsx
                <div className="w-12 h-12 bg-primary/10 text-primary rounded-2xl flex items-center justify-center shadow-inner">
                  <Clock size={24} />
                </div>
```

Change line 489:

```tsx
                    <span className="text-4xl font-black text-slate-800 tracking-tighter">
```

to:

```tsx
                    <span className="text-2xl font-black text-slate-800 tracking-tighter">
```

Change line 492:

```tsx
                    {etaMinutesProp > 0 && <span className="text-sm font-bold text-slate-500 uppercase">Mins</span>}
```

to:

```tsx
                    {etaMinutesProp > 0 && <span className="text-xs font-bold text-slate-500 uppercase">Mins</span>}
```

- [ ] **Step 4: Shrink the cancelled heading**

In `src/components/OrderTracker.tsx` line 358, change:

```tsx
              <h3 className="text-3xl font-black font-mono tracking-tighter">ORDER CANCELLED</h3>
```

to:

```tsx
              <h3 className="text-2xl font-black font-mono tracking-tighter">ORDER CANCELLED</h3>
```

- [ ] **Step 5: Run the test file to verify pass**

Run: `npx vitest run src/components/OrderTracker.test.tsx`
Expected: PASS — the two new cases plus all existing OrderTracker cases (step status, cancel window, phone fallback, polling).

- [ ] **Step 6: Run lint**

Run: `npm run lint`
Expected: clean.

- [ ] **Step 7: Commit**

```bash
git add src/components/OrderTracker.tsx src/components/OrderTracker.test.tsx
git commit -m "fix(customer): shrink bottom-sheet ETA and cancelled typography"
```

---

## Verification Ladder

Run the smallest tier that proves the change; finish the batch at Tier 3 + E2E smoke.

- **Tier 1 (per task):** `npm run lint` + `npx vitest run <the task's test file(s)>` — executes VC-1…VC-10.
- **Tier 2 (after Task 2's Home restructure):** `npm run lint && npm run build`.
- **Tier 3 (session end / batch):** `npm run lint && npm run test && npm run build`.
- **E2E (VC-11):** `npm run test:e2e:smoke` — this exercises the frozen `order-status-heading` contract end-to-end after the element moved into the header:
  - `cod-happy-path.spec.ts:340-343` → `toContainText('delivered')`
  - `cod-cancel-window.spec.ts:119` → `cancelled`
  - `w2-w5-manual-verification.spec.ts:262,293` → `confirmed` / `out for delivery`
  - `failure-path-sweep.spec.ts:307-313` → live `preparing`/`ready` updates
- **Manual (VC-12):** 320 / 768 / 1440px visual check of the three surfaces.

## Self-Review

- **Spec coverage:** §1 Recent Orders overlap → Task 1 (VC-1, VC-2). §2 drop Track Order + surface status → Task 3 (VC-6, VC-7, VC-8). §2 shrink sheet type → Task 4 (VC-9, VC-10). §3 home hero type + no white strip + white logo → Task 2 (VC-3, VC-4, VC-5). §4 type strategy → decided (keep `.customer-type` ramp; fix raw `clamp`/literal overrides) and executed in Tasks 2 + 4. Open questions (shared clearance, where status lives) → resolved via `.customer-header-offset` (Task 1) and `Header.rightSlot` (Task 3).
- **Verification is behavioral:** every VC renders real components/pages with mocked data and asserts rendered DOM/className; none is satisfied by a passing lint/build alone.
- **Placeholder scan:** none — every code step shows full code.
- **Type consistency:** `Header` gains one optional prop `rightSlot?: ReactNode`; `data-testid="order-status-heading"` name and `.replace(/_/g, ' ')` transform are identical before/after; `.customer-header-offset` class name is identical across Tasks 1-2 and the test.
- **Risk note:** the only intentional DOM relocation is moving `order-status-heading` from the floating chip into the header; it retains the exact testid and pure status text so all six asserting tests remain valid.
