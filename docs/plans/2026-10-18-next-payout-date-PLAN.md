# Next Payout Date Display Implementation Plan (Spec Part C)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show one display-only line — "Next payout: <date>" — in the rider earnings view, driven by an env-configured weekday with a safe Thursday default.

**Architecture:** A pure, IST-aware date helper (`src/lib/payout.ts`) computes the next strictly-future occurrence of a configured weekday (0=Sun..6=Sat) using the same manual `+5.5h` IST offset as `src/lib/weekRange.ts`. The weekday comes from `NEXT_PUBLIC_PAYOUT_WEEKDAY` (parsed with a Thursday fallback). `EarningsView` renders the formatted date between the "Today's Earnings" card and the weekly chart. No DB writes, no payout engine, no ledger changes.

**Tech Stack:** Next.js, TypeScript strict, `Intl.DateTimeFormat` with `timeZone: 'Asia/Kolkata'`, Vitest + Testing Library.

## Global Constraints

- App timezone is **Asia/Kolkata (IST, UTC+5:30)**; there is no `TZ` env var. Use manual `+5.5h` offset for date math and `Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', ... })` for display (mirrors `src/lib/weekRange.ts`).
- `NEXT_PUBLIC_*` must be read as a literal `process.env.NEXT_PUBLIC_PAYOUT_WEEKDAY` so Next inlines it at build.
- Env absent/invalid → sensible default (Thursday) without crashing.
- No restaurant-specific values; `NEXT_PUBLIC_PAYOUT_WEEKDAY` is generic.
- Date helpers must accept an injected `now: Date` for deterministic tests (pattern from `src/lib/plans.ts` / `src/tests/unit/lib/plans.test.ts`).
- Verification tier: **Tier 1** after each task; **Tier 2** once at the end.

---

### Task 1: Payout weekday helpers

**Files:**
- Create: `src/lib/payout.ts`
- Test: `src/tests/unit/lib/payout.test.ts` (new)

**Interfaces:**
- Produces:
  - `parsePayoutWeekday(raw: string | undefined): number` — returns 0..6, default 4.
  - `getPayoutWeekday(): number` — reads `process.env.NEXT_PUBLIC_PAYOUT_WEEKDAY`.
  - `getNextPayoutDate(weekday: number, now?: Date): string` — `YYYY-MM-DD`, strictly future in IST.
  - `formatPayoutDate(dateStr: string): string` — e.g. `"Thursday, 28 May"` (IST).

- [ ] **Step 1: Write the failing test**

Create `src/tests/unit/lib/payout.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { parsePayoutWeekday, getNextPayoutDate, formatPayoutDate } from '@/lib/payout';

describe('parsePayoutWeekday', () => {
  it('defaults to Thursday (4) when unset', () => {
    expect(parsePayoutWeekday(undefined)).toBe(4);
    expect(parsePayoutWeekday('')).toBe(4);
  });
  it('accepts weekday names case-insensitively', () => {
    expect(parsePayoutWeekday('thursday')).toBe(4);
    expect(parsePayoutWeekday('Sunday')).toBe(0);
  });
  it('accepts numeric 0-6', () => {
    expect(parsePayoutWeekday('0')).toBe(0);
    expect(parsePayoutWeekday('6')).toBe(6);
  });
  it('falls back to Thursday on garbage', () => {
    expect(parsePayoutWeekday('funday')).toBe(4);
    expect(parsePayoutWeekday('9')).toBe(4);
  });
});

describe('getNextPayoutDate', () => {
  // 2026-05-25 06:00 UTC = Mon 25 May 11:30 IST
  it('returns the upcoming Thursday for a Monday', () => {
    expect(getNextPayoutDate(4, new Date('2026-05-25T06:00:00Z'))).toBe('2026-05-28');
  });
  it('rolls a full week when today is the payout day', () => {
    // 2026-05-28 06:00 UTC = Thu 28 May 11:30 IST
    expect(getNextPayoutDate(4, new Date('2026-05-28T06:00:00Z'))).toBe('2026-06-04');
  });
  it('is deterministic', () => {
    const d = new Date('2026-05-25T06:00:00Z');
    expect(getNextPayoutDate(4, d)).toBe(getNextPayoutDate(4, d));
  });
});

describe('formatPayoutDate', () => {
  it('formats an IST date', () => {
    expect(formatPayoutDate('2026-05-28')).toContain('28');
    expect(formatPayoutDate('')).toBe('');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/lib/payout.test.ts`
Expected: FAIL — module `@/lib/payout` not found.

- [ ] **Step 3: Implement**

Create `src/lib/payout.ts`:

```ts
// Rider "Next payout" weekday is display-only (Spec Part C). No payout engine,
// no ledger. Weekday is env-driven; default Thursday (Zomato precedent).
export const WEEKDAY_NAMES = [
  'Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday',
] as const;

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export function parsePayoutWeekday(raw: string | undefined): number {
  if (!raw) return 4;
  const v = raw.trim().toLowerCase();
  const byName = WEEKDAY_NAMES.findIndex((n) => n.toLowerCase() === v);
  if (byName >= 0) return byName;
  const n = Number(v);
  if (Number.isInteger(n) && n >= 0 && n <= 6) return n;
  return 4;
}

export function getPayoutWeekday(): number {
  return parsePayoutWeekday(process.env.NEXT_PUBLIC_PAYOUT_WEEKDAY);
}

export function getNextPayoutDate(weekday: number, now?: Date): string {
  const base = now ?? new Date();
  const indiaTime = new Date(base.getTime() + IST_OFFSET_MS);
  const current = indiaTime.getUTCDay();
  let delta = (weekday - current + 7) % 7;
  if (!delta) delta = 7; // strictly future
  const target = new Date(indiaTime);
  target.setUTCDate(target.getUTCDate() + delta);
  return target.toISOString().split('T')[0];
}

export function formatPayoutDate(dateStr: string): string {
  if (!dateStr) return '';
  const d = new Date(`${dateStr}T00:00:00+05:30`);
  if (isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'short',
  }).format(d);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/tests/unit/lib/payout.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/payout.ts src/tests/unit/lib/payout.test.ts
git commit -m "feat(rider): IST next-payout weekday helpers"
```

---

### Task 2: Document the env var

**Files:**
- Modify: `.env.example:59`

**Interfaces:** none.

- [ ] **Step 1: Add the entry**

Insert after the `NEXT_PUBLIC_GRACE_PERIOD_MS` block (line 59):

```dotenv
# Rider "Next payout" weekday shown in the rider app (display-only).
# Accepts a weekday name (Monday..Sunday) or 0=Sunday..6=Saturday. Default: Thursday.
NEXT_PUBLIC_PAYOUT_WEEKDAY=Thursday
```

- [ ] **Step 2: Commit**

```bash
git add .env.example
git commit -m "docs(env): document NEXT_PUBLIC_PAYOUT_WEEKDAY"
```

---

### Task 3: Render the line in the rider earnings view

**Files:**
- Modify: `src/components/rider/EarningsView.tsx:1-99`
- Test: `src/components/rider/EarningsView.test.tsx` (append)

**Interfaces:**
- Consumes: `getPayoutWeekday`, `getNextPayoutDate`, `formatPayoutDate` (Task 1).

- [ ] **Step 1: Write the failing test**

Append to `src/components/rider/EarningsView.test.tsx` (its existing mocks for `@/lib/weekRange`, `@/app/actions/riderActions`, `@/app/actions/settlementActions` stay). Add:

```tsx
import { vi } from 'vitest';
vi.mock('@/lib/payout', () => ({
  getPayoutWeekday: () => 4,
  getNextPayoutDate: () => '2026-05-28',
  formatPayoutDate: () => 'Thursday, 28 May',
}));

it('shows the next payout date line', async () => {
  await act(async () => {
    render(<EarningsView riderId="r1" todayEarnings={0} todayDeliveries={0} todayDistanceKm={0} todayBonus={0} todayDeliveryFees={0} todayPickupPay={0} />);
  });
  expect(screen.getByText(/next payout/i)).toBeInTheDocument();
  expect(screen.getByTestId('next-payout-date')).toHaveTextContent('Thursday, 28 May');
});
```

> `vi.mock` is hoisted, so the mock is applied even though written below imports. Ensure the existing `vi.mock` calls stay at the top of the file.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/rider/EarningsView.test.tsx`
Expected: FAIL — no "Next payout" text / `next-payout-date` testid.

- [ ] **Step 3: Implement**

In `src/components/rider/EarningsView.tsx`:
1. Add imports:
```ts
import { getPayoutWeekday, getNextPayoutDate, formatPayoutDate } from '@/lib/payout';
import { CalendarClock } from 'lucide-react';
```
(Add `CalendarClock` to the existing `lucide-react` import line.)
2. Inside the component, before `return`, compute once:
```ts
  const nextPayout = formatPayoutDate(getNextPayoutDate(getPayoutWeekday()));
```
3. Insert between the Today Summary card (ends line 89) and the Weekly Chart (line 91):
```tsx
      {/* Next payout (display-only, Spec Part C) */}
      <div className="bg-[#252525] border border-[#363636] rounded-2xl p-4 flex items-center justify-between">
        <span className="flex items-center gap-2 text-xs font-medium text-[#9C9C9C]">
          <CalendarClock size={16} className="text-[#3AB757]" />
          Next payout
        </span>
        <span data-testid="next-payout-date" className="text-sm font-bold text-white">
          {nextPayout}
        </span>
      </div>
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/components/rider/EarningsView.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/rider/EarningsView.tsx src/components/rider/EarningsView.test.tsx
git commit -m "feat(rider): show next payout date line"
```

---

## Self-Review

**Spec coverage (Part C):**
- "Rider UI shows one line: Next payout: <date>" → Task 3. ✅
- "Payout weekday env/config-driven — no hardcoded weekday in code" → `parsePayoutWeekday` default lives in one helper; weekday comes from env (Task 1, 2). ✅
- "Display-only: no payout engine, no ledger changes" → no DB touched. ✅
- "Date always in the future, correct next occurrence" → `delta === 0 → 7` (Task 1, tested). ✅
- "Timezone-correct" → IST offset + `Asia/Kolkata` formatter (Task 1). ✅
- "Env var absent → sensible default (Thursday) without crashing" → `parsePayoutWeekday` (Task 1, tested). ✅

**Type consistency:** `getNextPayoutDate(weekday, now?)` used in Task 3; `formatPayoutDate(string)` consumes its `YYYY-MM-DD` output. `CalendarClock` is a valid lucide-react icon name.

---

## Verification Criteria (for a `/goal` session)

Success is **behavioral**, not build-green. Each row is a business rule from Spec Part C and the test that proves it. A `/goal` session is done only when every row passes.

| # | Business rule (spec) | Proving test | Command |
|---|----------------------|--------------|---------|
| C1 | The date is always **strictly in the future** (today = payout day rolls a full week) | `src/tests/unit/lib/payout.test.ts` | `npx vitest run src/tests/unit/lib/payout.test.ts` |
| C2 | Correct next occurrence across the IST midnight boundary (timezone-correct) | `src/tests/unit/lib/payout.test.ts` (Task 4) | (same file) |
| C3 | Env var absent or invalid falls back to Thursday without crashing | `src/tests/unit/lib/payout.test.ts` | (same file) |
| C4 | The weekday is env-driven, not hardcoded (no literal weekday branch in the calculator) | `src/tests/unit/payoutConfig.test.ts` (Task 4) | `npx vitest run src/tests/unit/payoutConfig.test.ts` |
| C5 | The line renders in the rider earnings view | `src/components/rider/EarningsView.test.tsx` | `npx vitest run src/components/rider/EarningsView.test.tsx` |

`/goal` successCriteria (paste-ready):

> The rider app shows "Next payout: <date>" for the env-configured weekday (default Thursday); the date is always strictly in the future and correct across the IST midnight boundary; a missing/invalid env var never crashes; no weekday is hardcoded in the date math. Proven by tests C1-C5 passing.

---

### Task 4: Behavioral verification — IST boundary + env-driven gate

**Files:**
- Modify: `src/tests/unit/lib/payout.test.ts` (append)
- Test: `src/tests/unit/payoutConfig.test.ts` (new)

**Interfaces:**
- Consumes: `getNextPayoutDate`, `src/lib/payout.ts` source.

- [ ] **Step 1: Append the boundary tests**

Append to `src/tests/unit/lib/payout.test.ts` inside the `getNextPayoutDate` describe block:

```ts
  it('is timezone-correct at the IST midnight boundary', () => {
    // Wed 27 May 2026 18:29:59 UTC = Wed 23:59:59 IST -> next Thursday is 28 May
    expect(getNextPayoutDate(4, new Date('2026-05-27T18:29:59Z'))).toBe('2026-05-28');
    // Wed 27 May 2026 18:30:00 UTC = Thu 00:00:00 IST -> already payout day -> roll to 4 June
    expect(getNextPayoutDate(4, new Date('2026-05-27T18:30:00Z'))).toBe('2026-06-04');
  });
```

- [ ] **Step 2: Write the env-driven source gate**

Create `src/tests/unit/payoutConfig.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

const src = readFileSync(join(process.cwd(), 'src/lib/payout.ts'), 'utf8');

describe('payout weekday is env-driven (Spec Part C)', () => {
  it('reads the weekday from the env var', () => {
    expect(src).toMatch(/process\.env\.NEXT_PUBLIC_PAYOUT_WEEKDAY/);
  });
  it('formats in IST', () => {
    expect(src).toMatch(/Intl\.DateTimeFormat/);
    expect(src).toMatch(/Asia\/Kolkata/);
  });
  it('does not branch on a hardcoded weekday other than the Thursday default', () => {
    // The only numeric weekday literal allowed is the fallback default (4).
    const numericWeekdays = src.match(/===\s*[0-6]\b/g) ?? [];
    expect(numericWeekdays).toEqual([]);
  });
});
```

- [ ] **Step 3: Run tests to verify they pass**

Run: `npx vitest run src/tests/unit/lib/payout.test.ts src/tests/unit/payoutConfig.test.ts`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/tests/unit/lib/payout.test.ts src/tests/unit/payoutConfig.test.ts
git commit -m "test(payout): IST boundary + env-driven weekday gate (C2, C4)"
```

---

## Goal Runner — Aggregate Command

```bash
npm run lint && npx vitest run \
  src/tests/unit/lib/payout.test.ts \
  src/tests/unit/payoutConfig.test.ts \
  src/components/rider/EarningsView.test.tsx
