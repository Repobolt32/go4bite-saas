# Petpooja-Style Billing Implementation Plan (Bare-Minimum Revision)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **Revision note (2026-10-17):** Supersedes the earlier 8-task version after a scope review. Directives: no COD (online payment only), bare-minimum bill format, not targeting legal compliance, maximum adaptability of printed-vs-code content. The existing `tax_enabled` boolean stays the single master switch; the 3-mode `tax_mode` system, composition/"Bill of Supply" wording, `show_phone`/`show_address` toggles and conditional-GSTIN logic are dropped.

**Goal:** Make the printed bill match the Petpooja layout — `TAX INVOICE` (when GST breakup is on), FSSAI, `Qty x Item … Amount`, `Taxable Value`, CGST/SGST, GSTIN whenever present, no `PAID` stamp, no COD line — with only two new knobs (editable GST rate, editable bill footer). Everything else adapts automatically: a line prints only when its data exists.

**Architecture:** Display-only. Order totals stay server-authoritative in `orderActions.ts` (untouched) and `GRAND TOTAL` always equals `orders.total_amount`. `restaurant_profile` gains `gst_rate` + `bill_footer`; those plus the existing `fssai_license`, `gstin`, `tax_enabled` are threaded through `getOrderForPrint` → `PrintDTO` → `electron/printer/bill.js`.

**Tech Stack:** Next.js App Router server actions, Supabase/Postgres migrations, React (admin settings), Electron ESC/POS (`node-thermal-printer`), Vitest.

## Global Constraints

- No restaurant-specific values in code, migrations, or tests — template rule. Branding flows through `restaurant_profile` / env.
- Migrations stay restaurant-neutral. The new migration **must** be appended to the chronological `const files = [...]` allowlist in `scripts/apply_migrations.mjs` or `runnerCoverage.test.ts` fails.
- This revision adds **no new document-type modes**. `tax_enabled` (already in DB/actions/UI) is the master switch: on → tax rows + `TAX INVOICE`; off → plain `RECEIPT`.
- TypeScript strict — no `any`. Server Actions return `{ success, data?, error? }`.
- Do NOT touch `src/lib/razorpay.ts` or auth code.
- Ordering code (`src/app/actions/orderActions.ts`, `src/lib/offers.ts`, `src/lib/pricing.ts`) requires **no change**.
- Print is best-effort: `canPrint()` is the gate. Never make printing a hard requirement of any flow.
- Bill renders at 48 columns. KOT layout is unchanged.
- Verification tiers (AGENTS.md): Tier 1 = `npm run lint` + targeted `npx vitest run`; Tier 2 (this change) = Tier 1 + `npm run build`; Tier 3 = session end full suite.

## Explicitly Out of Scope (revisit only if a clone needs it)

- `tax_mode` 3-way enum, "BILL OF SUPPLY" / composition taxable-person wording, tax-mode backfill + CHECK constraint.
- `show_phone` / `show_address` per-bill toggles (address/phone already print only when present).
- Requiring GSTIN only in a "registered" mode (GSTIN validation stays as-is today).
- Per-FY gap-free invoice serial, amount-in-words, digital/email bill fallback.

## File Structure

| File | Responsibility |
|------|----------------|
| `supabase/migrations/20261017000000_restaurant_profile_billing_settings.sql` (create) | Add `gst_rate NUMERIC NOT NULL DEFAULT 5`, `bill_footer TEXT` |
| `scripts/apply_migrations.mjs` (modify) | Register the new migration in the allowlist |
| `src/types/database.types.ts` (modify) | Add `gst_rate` / `bill_footer` to `restaurant_profile` Row/Insert/Update |
| `electron/printer/billMath.js` (modify) | Parameterise the GST rate (was hard-coded 5%) |
| `electron/printer/format.js` (modify) | Widen `row()` to 48 cols |
| `electron/printer/bill.js` (modify) | Rewrite to Petpooja layout; always `Paid Online` |
| `src/types/print.ts` (modify) | Add `fssaiLicense`, `gstRate`, `billFooter` to `PrintRestaurant` |
| `src/app/actions/printActions.ts` (modify) | Select + map the new profile fields |
| `src/app/actions/restaurantProfileActions.ts` (modify) | `gstRate` / `billFooter` get/save/validate |
| `src/components/admin/RestaurantInfoForm.tsx` (modify) | GST rate + bill footer inputs |
| `src/tests/unit/migrations/restaurantProfileBillingSettings.test.ts` (create) | Migration + allowlist guard |
| `src/tests/unit/printer/electronPrint.test.ts` (modify) | billMath rate + bill layout coverage |
| `src/tests/unit/actions/printActions.test.ts` (modify) | DTO coverage |
| `src/tests/unit/actions/restaurantProfileActions.test.ts` (modify) | gstRate / billFooter coverage |
| `src/tests/unit/components/RestaurantInfoForm.test.tsx` (modify) | Form coverage |

---

### Task 1: DB migration, generated types, runner allowlist

**Files:**
- Create: `supabase/migrations/20261017000000_restaurant_profile_billing_settings.sql`
- Modify: `scripts/apply_migrations.mjs:77`
- Modify: `src/types/database.types.ts` (`restaurant_profile` Row/Insert/Update)
- Test: `src/tests/unit/migrations/restaurantProfileBillingSettings.test.ts` (create)

**Interfaces:**
- Consumes: existing `public.restaurant_profile` (from `20261004020000_restaurant_profile.sql`; `tax_enabled` from `20261009000000_restaurant_profile_tax_enabled.sql`).
- Produces: columns `gst_rate NUMERIC NOT NULL DEFAULT 5`, `bill_footer TEXT`. No other columns; nothing is backfilled.

- [ ] **Step 1: Write the failing test**

Create `src/tests/unit/migrations/restaurantProfileBillingSettings.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const RUNNER = join(process.cwd(), 'scripts', 'apply_migrations.mjs');
const FILE = '20261017000000_restaurant_profile_billing_settings.sql';

describe('restaurant_profile billing settings migration', () => {
  it('exists on disk and adds gst_rate + bill_footer', () => {
    expect(readdirSync(MIGRATIONS_DIR)).toContain(FILE);
    const sql = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS gst_rate NUMERIC NOT NULL DEFAULT 5/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS bill_footer TEXT/);
  });

  it('is registered in the migration runner allowlist', () => {
    expect(readFileSync(RUNNER, 'utf8')).toContain(`supabase/migrations/${FILE}`);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/migrations/restaurantProfileBillingSettings.test.ts`
Expected: FAIL (ENOENT reading the migration file).

- [ ] **Step 3: Create the migration**

Create `supabase/migrations/20261017000000_restaurant_profile_billing_settings.sql`:

```sql
-- Display-only billing settings for the printed bill (restaurant-neutral).
-- gst_rate parameterises the inclusive CGST/SGST split; bill_footer is the
-- per-restaurant footer line.
ALTER TABLE public.restaurant_profile
  ADD COLUMN IF NOT EXISTS gst_rate NUMERIC NOT NULL DEFAULT 5,
  ADD COLUMN IF NOT EXISTS bill_footer TEXT;
```

- [ ] **Step 4: Register the migration in the runner allowlist**

In `scripts/apply_migrations.mjs`, add a line immediately after the last entry `'supabase/migrations/20261015120000_tracking_pipeline.sql',`:

```js
  'supabase/migrations/20261017000000_restaurant_profile_billing_settings.sql',
```

- [ ] **Step 5: Add the columns to generated types**

In `src/types/database.types.ts`, inside `restaurant_profile.Row` add:

```ts
          bill_footer: string | null
          gst_rate: number
```

In `restaurant_profile.Insert` and `restaurant_profile.Update` add the optional forms:

```ts
          bill_footer?: string | null
          gst_rate?: number
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `npx vitest run src/tests/unit/migrations/restaurantProfileBillingSettings.test.ts src/tests/unit/migrations/runnerCoverage.test.ts`
Expected: PASS (both files green).

- [ ] **Step 7: Commit**

```bash
git add supabase/migrations/20261017000000_restaurant_profile_billing_settings.sql scripts/apply_migrations.mjs src/types/database.types.ts src/tests/unit/migrations/restaurantProfileBillingSettings.test.ts
git commit -m "feat(billing): add restaurant_profile gst_rate + bill_footer columns"
```

---

### Task 2: Parameterise the GST rate in `computeBillMath`

**Files:**
- Modify: `electron/printer/billMath.js:5-29`
- Test: `src/tests/unit/printer/electronPrint.test.ts:58-81`

**Interfaces:**
- Consumes: nothing new.
- Produces: `computeBillMath({ itemsSubtotal, discountAmount, deliveryFee, totalAmount, taxEnabled, gstRate })` — `gstRate` optional, defaults to 5; return shape unchanged `{ taxable, base, cgst, sgst, taxTotal, roundOff }`.

- [ ] **Step 1: Write the failing test**

Add a case inside the `describe('computeBillMath (inclusive GST)')` block in `src/tests/unit/printer/electronPrint.test.ts`:

```ts
  it('splits inclusive tax at a custom rate (12% -> 112 = 100 + 6 + 6)', () => {
    const m = computeBillMath({ itemsSubtotal: 112, discountAmount: 0, deliveryFee: 0, totalAmount: 112, taxEnabled: true, gstRate: 12 });
    expect(m.taxTotal).toBe(12);
    expect(m.cgst).toBe(6);
    expect(m.sgst).toBe(6);
    expect(m.base).toBe(100);
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/printer/electronPrint.test.ts -t "custom rate"`
Expected: FAIL (taxTotal is 5.33 because the rate is hard-coded).

- [ ] **Step 3: Implement the parameterised rate**

Replace `computeBillMath` in `electron/printer/billMath.js` (lines 5-29) with:

```js
function computeBillMath({ itemsSubtotal, discountAmount, deliveryFee, totalAmount, taxEnabled, gstRate }) {
  const subtotal = round2(itemsSubtotal);
  const discount = round2(discountAmount || 0);
  const delivery = round2(deliveryFee || 0);
  const grand = round2(totalAmount);
  const taxable = round2(subtotal - discount);
  const rate = Number(gstRate) > 0 ? Number(gstRate) : 5;

  if (!taxEnabled) {
    return {
      taxable,
      base: taxable,
      cgst: 0,
      sgst: 0,
      taxTotal: 0,
      roundOff: round2(grand - (taxable + delivery)),
    };
  }

  const taxTotal = round2((taxable * rate) / (100 + rate));
  const cgst = round2(taxTotal / 2);
  const sgst = round2(taxTotal - cgst);
  const base = round2(taxable - taxTotal);
  const roundOff = round2(grand - (base + taxTotal + delivery));
  return { taxable, base, cgst, sgst, taxTotal, roundOff };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/tests/unit/printer/electronPrint.test.ts`
Expected: PASS (existing 5% assertions unchanged: 479 → 456.19 + 22.81).

- [ ] **Step 5: Commit**

```bash
git add electron/printer/billMath.js src/tests/unit/printer/electronPrint.test.ts
git commit -m "feat(billing): parameterise GST rate in computeBillMath"
```

---

### Task 3: Widen `row()` and rewrite `buildBill` to the Petpooja layout

**Files:**
- Modify: `electron/printer/format.js:11-14`
- Modify: `electron/printer/bill.js` (full rewrite)
- Test: `src/tests/unit/printer/electronPrint.test.ts:36-123`

**Interfaces:**
- Consumes: `PrintDTO` with `restaurant.fssaiLicense`, `restaurant.gstRate`, `restaurant.billFooter` (defined in Task 4) plus existing `gstin`, `taxEnabled`.
- Produces: `module.exports = { buildBill, itemLine }`. Payment line is always `Paid Online`; the string `Cash on Delivery` and a standalone `PAID` stamp never print. Title is `TAX INVOICE` when `taxEnabled` else `RECEIPT`. Footer is `restaurant.billFooter` or the current default `Thanks & Visit Again !!!`.

- [ ] **Step 1: Write the failing tests**

In `src/tests/unit/printer/electronPrint.test.ts`, update the `dto.restaurant` fixture (lines 51-55) to:

```ts
  restaurant: {
    name: 'Test Restaurant', address: '12 Test Street', city: 'Pune',
    state: 'Maharashtra', pincode: '411001', phone: '9876543210',
    gstin: '07ABCDE1234F1Z5', fssaiLicense: '12345678901234',
    gstRate: 5, taxEnabled: true, billFooter: 'Thanks & Visit Again !!!',
  },
```

Replace the whole `describe('buildBill', ...)` block (lines 97-123) with:

```ts
describe('buildBill', () => {
  it('prints a TAX INVOICE with FSSAI, GSTIN, GST split and grand total', () => {
    const p = makePrinterStub();
    buildBill(p, dto);
    expect(p.calls).toContain('println:TAX INVOICE');
    expect(p.calls.some((c) => c.includes('FSSAI: 12345678901234'))).toBe(true);
    expect(p.calls.some((c) => c.includes('GSTIN: 07ABCDE1234F1Z5'))).toBe(true);
    expect(p.calls.some((c) => c.includes('1 x Chicken Chilli Dry'))).toBe(true);
    expect(p.calls.some((c) => c.includes('2 x Butter Naan'))).toBe(true);
    expect(p.calls.some((c) => c.includes('Taxable Value') && c.includes('479.00'))).toBe(true);
    expect(p.calls.some((c) => c.includes('CGST 2.5%') && c.includes('11.41'))).toBe(true);
    expect(p.calls.some((c) => c.includes('SGST 2.5%') && c.includes('11.40'))).toBe(true);
    expect(p.calls.some((c) => c.includes('GRAND TOTAL') && c.includes('Rs. 499.00'))).toBe(true);
    expect(p.calls).toContain('println:Paid Online');
    expect(p.calls.some((c) => c.includes('Thanks & Visit Again'))).toBe(true);
    expect(p.calls).toContain('cut');
  });

  it('never prints a PAID stamp or a Cash on Delivery line, even for cod payment_method', () => {
    const p = makePrinterStub();
    buildBill(p, { ...dto, paymentMethod: 'cod' });
    expect(p.calls.some((c) => c === 'println:PAID')).toBe(false);
    expect(p.calls.some((c) => c.includes('Cash on Delivery'))).toBe(false);
    expect(p.calls).toContain('println:Paid Online');
  });

  it('prints a plain RECEIPT with no tax rows when taxEnabled is false', () => {
    const p = makePrinterStub();
    buildBill(p, { ...dto, restaurant: { ...dto.restaurant, taxEnabled: false } });
    expect(p.calls).toContain('println:RECEIPT');
    expect(p.calls.some((c) => c.includes('CGST'))).toBe(false);
    expect(p.calls.some((c) => c.includes('Taxable Value'))).toBe(false);
  });

  it('uses the profile footer and omits GSTIN/FSSAI lines when empty', () => {
    const p = makePrinterStub();
    buildBill(p, {
      ...dto,
      restaurant: { ...dto.restaurant, billFooter: 'Visit Soon', gstin: '', fssaiLicense: '' },
    });
    expect(p.calls.some((c) => c.includes('Visit Soon'))).toBe(true);
    expect(p.calls.some((c) => c.includes('GSTIN'))).toBe(false);
    expect(p.calls.some((c) => c.includes('FSSAI'))).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/tests/unit/printer/electronPrint.test.ts`
Expected: FAIL (`TAX INVOICE`, `FSSAI`, `1 x ...`, `Taxable Value` not found; old `PAID`/`Cash on Delivery` still present).

- [ ] **Step 3: Widen `row()`**

Replace the `row` function in `electron/printer/format.js` (lines 11-14) with:

```js
function row(label, value) {
  const l = label.length > 36 ? label.slice(0, 36) : label.padEnd(36);
  return `${l}${String(value).padStart(12)}`;
}
```

(Only `bill.js` calls `row()` — verified via `rg "row\(" electron src`.)

- [ ] **Step 4: Rewrite `electron/printer/bill.js`**

Replace the whole file with:

```js
const { formatDateTime, money, row } = require('./format');
const { computeBillMath } = require('./billMath');

function itemLine(item) {
  const qty = String(item.quantity || 0);
  const name = String(item.name || '').slice(0, 30);
  const left = `${qty} x ${name}`.slice(0, 37);
  const amount = money(Number(item.price || 0) * Number(item.quantity || 0)).padStart(11);
  return left.padEnd(37) + amount;
}

function buildBill(printer, dto) {
  const r = dto.restaurant || {};
  const items = Array.isArray(dto.items) ? dto.items : [];
  const taxed = !!r.taxEnabled;
  const rate = Number(r.gstRate) > 0 ? Number(r.gstRate) : 5;
  const math = computeBillMath({
    itemsSubtotal: dto.itemsSubtotal,
    discountAmount: dto.discountAmount,
    deliveryFee: dto.deliveryFee,
    totalAmount: dto.totalAmount,
    taxEnabled: taxed,
    gstRate: rate,
  });
  const discount = Number(dto.discountAmount || 0);

  printer.alignCenter();
  printer.setTextDoubleHeight();
  printer.println(r.name || 'Restaurant');
  printer.setTextNormal();
  if (r.address) printer.println(r.address);
  const cityLine = [r.city, r.pincode].filter(Boolean).join(' - ');
  if (cityLine) printer.println(cityLine);
  if (r.phone) printer.println(`Ph: ${r.phone}`);
  if (r.gstin) printer.println(`GSTIN: ${r.gstin}`);
  if (r.fssaiLicense) printer.println(`FSSAI: ${r.fssaiLicense}`);
  printer.println(taxed ? 'TAX INVOICE' : 'RECEIPT');
  printer.drawLine();

  printer.println(`Bill No: ${dto.orderNo}   Date: ${formatDateTime(dto.createdAt)}`);
  if (dto.customerName) printer.println(`Customer: ${dto.customerName}`);
  if (dto.customerAddress) printer.println(`Addr: ${dto.customerAddress}`);
  printer.drawLine();

  printer.alignLeft();
  printer.println(`${'Qty Item'.padEnd(37)}${'Amount'.padStart(11)}`);
  for (const item of items) printer.println(itemLine(item));
  printer.drawLine();

  printer.println(row('Sub Total', money(dto.itemsSubtotal)));
  if (discount > 0) printer.println(row('Discount', `-${money(discount)}`));
  if (taxed) {
    printer.println(row('Taxable Value', money(math.taxable)));
    if (math.taxTotal > 0) {
      printer.println(row(`CGST ${rate / 2}%`, money(math.cgst)));
      printer.println(row(`SGST ${rate / 2}%`, money(math.sgst)));
    }
  }
  if (Number(dto.deliveryFee) > 0) printer.println(row('Delivery Fee', money(dto.deliveryFee)));
  if (math.roundOff !== 0) {
    printer.println(row('Round off', `${math.roundOff > 0 ? '+' : ''}${money(math.roundOff)}`));
  }
  printer.bold(true);
  printer.setTextDoubleHeight();
  printer.println(row('GRAND TOTAL', `Rs. ${money(dto.totalAmount)}`));
  printer.setTextNormal();
  printer.bold(false);
  printer.drawLine();
  printer.println('Paid Online');
  printer.println(r.billFooter || 'Thanks & Visit Again !!!');
  printer.drawLine();
  printer.cut();
}

module.exports = { buildBill, itemLine };
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run src/tests/unit/printer/electronPrint.test.ts`
Expected: PASS (all `buildBill`, `buildKOT`, `computeBillMath`, and `printReceipt service` tests).

- [ ] **Step 6: Commit**

```bash
git add electron/printer/format.js electron/printer/bill.js src/tests/unit/printer/electronPrint.test.ts
git commit -m "feat(billing): rewrite bill to Petpooja layout, drop COD/PAID"
```

---

### Task 4: Thread the new fields through `PrintDTO` and `getOrderForPrint`

**Files:**
- Modify: `src/types/print.ts:7-16`
- Modify: `src/app/actions/printActions.ts:54-93`
- Test: `src/tests/unit/actions/printActions.test.ts`

**Interfaces:**
- Consumes: `restaurant_profile` columns from Task 1; `fssai_license` (already stored).
- Produces: `PrintRestaurant` gains `fssaiLicense: string`, `gstRate: number`, `billFooter: string`. `taxEnabled` is retained unchanged.

- [ ] **Step 1: Write the failing test**

In `src/tests/unit/actions/printActions.test.ts`, update `profileRow` (lines 35-39) to:

```ts
const profileRow = {
  name: 'Test Restaurant', phone: '9876543210', address: '12 Test Street',
  city: 'Pune', state: 'Maharashtra', pincode: '411001', gstin: '07ABCDE1234F1Z5',
  fssai_license: '12345678901234', gst_rate: 5, bill_footer: 'Thanks', tax_enabled: true,
};
```

Update the `returns full DTO...` assertion (line 90) to:

```ts
      restaurant: {
        name: 'Test Restaurant', gstin: '07ABCDE1234F1Z5', fssaiLicense: '12345678901234',
        gstRate: 5, billFooter: 'Thanks', taxEnabled: true,
      },
```

Update the missing-profile defaults (lines 110-112) to:

```ts
    expect(res.data?.restaurant).toEqual({
      name: '', address: '', city: '', state: '', pincode: '', phone: '', gstin: '',
      fssaiLicense: '', gstRate: 5, billFooter: '', taxEnabled: false,
    });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/actions/printActions.test.ts`
Expected: FAIL (missing `fssaiLicense` / `gstRate` / `billFooter` on the returned DTO).

- [ ] **Step 3: Extend the `PrintRestaurant` interface**

Add to `PrintRestaurant` in `src/types/print.ts` (keep the existing fields incl. `taxEnabled`):

```ts
  fssaiLicense: string;
  gstRate: number;
  billFooter: string;
```

- [ ] **Step 4: Update `printActions.ts`**

Extend the profile type (lines 54-58) to:

```ts
    let profile: {
      name: string | null; phone: string | null; address: string | null;
      city: string | null; state: string | null; pincode: string | null;
      gstin: string | null; tax_enabled: boolean | null;
      fssai_license: string | null; gst_rate: number | null; bill_footer: string | null;
    } | null = null;
```

Replace the select (line 63) with:

```ts
        .select('name, phone, address, city, state, pincode, gstin, tax_enabled, fssai_license, gst_rate, bill_footer')
```

Extend the `restaurant:` mapping (lines 84-93) with:

```ts
        fssaiLicense: profile?.fssai_license ?? '',
        gstRate: Number(profile?.gst_rate ?? 5),
        billFooter: profile?.bill_footer ?? '',
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run src/tests/unit/actions/printActions.test.ts src/tests/unit/printing/client.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/types/print.ts src/app/actions/printActions.ts src/tests/unit/actions/printActions.test.ts
git commit -m "feat(billing): thread FSSAI, GST rate and bill footer through PrintDTO"
```

---

### Task 5: `restaurantProfileActions` + admin form — GST rate & bill footer

**Files:**
- Modify: `src/app/actions/restaurantProfileActions.ts`
- Modify: `src/components/admin/RestaurantInfoForm.tsx`
- Test: `src/tests/unit/actions/restaurantProfileActions.test.ts`
- Test: `src/tests/unit/components/RestaurantInfoForm.test.tsx`

**Interfaces:**
- Consumes: `restaurant_profile` columns from Task 1.
- Produces: `RestaurantProfileData` gains `gstRate: number` (default 5) and `billFooter: string` (default `''`). `gstRate` must be `> 0` and `<= 100`; `billFooter` at most 120 chars. `taxEnabled` behaviour and GSTIN validation are unchanged.

- [ ] **Step 1: Write the failing tests**

In `src/tests/unit/actions/restaurantProfileActions.test.ts`:

Update the `get: no row` expectation (lines 238-250) to add `gstRate: 5,` and `billFooter: '',` after `iso_license: '',`.

Update the `get: row returned` expectation (line 277) to:

```ts
    expect(res.data).toEqual({ ...row, taxEnabled: false, gstRate: 5, billFooter: '' });
```

Append a new block after the `tax_enabled` describe:

```ts
describe('gst rate + bill footer', () => {
  it('defaults gstRate 5 and empty billFooter when columns absent', async () => {
    db.from.mockReturnValueOnce({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...validProfileRow }, error: null }) }) }),
    });
    const res = await getRestaurantProfile();
    expect(res.success).toBe(true);
    expect(res.data?.gstRate).toBe(5);
    expect(res.data?.billFooter).toBe('');
  });

  it('maps stored gst_rate and bill_footer', async () => {
    db.from.mockReturnValueOnce({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { ...validProfileRow, gst_rate: 12, bill_footer: 'Hi' }, error: null }) }) }),
    });
    const res = await getRestaurantProfile();
    expect(res.data?.gstRate).toBe(12);
    expect(res.data?.billFooter).toBe('Hi');
  });

  it('persists gst_rate and bill_footer on save', async () => {
    let captured: Record<string, unknown> = {};
    db.from.mockReturnValueOnce({
      upsert: async (payload: Record<string, unknown>) => { captured = payload; return { error: null }; },
    });
    const res = await saveRestaurantProfile({ ...validPayload, gstRate: 12, billFooter: 'Visit' });
    expect(res.success).toBe(true);
    expect(captured.gst_rate).toBe(12);
    expect(captured.bill_footer).toBe('Visit');
  });

  it('defaults gst_rate 5 and stores empty bill_footer as null when omitted', async () => {
    let captured: Record<string, unknown> = {};
    db.from.mockReturnValueOnce({
      upsert: async (payload: Record<string, unknown>) => { captured = payload; return { error: null }; },
    });
    const res = await saveRestaurantProfile(validPayload);
    expect(res.success).toBe(true);
    expect(captured.gst_rate).toBe(5);
    expect(captured.bill_footer).toBeNull();
  });

  it('rejects a gst rate above 100', async () => {
    const res = await saveRestaurantProfile({ ...validPayload, gstRate: 101 });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/gstRate/i);
    expect(db.from).not.toHaveBeenCalled();
  });
});
```

In `src/tests/unit/components/RestaurantInfoForm.test.tsx`, add `gstRate: 12, billFooter: 'Visit again'` to the `profileRow.data` fixture (after `taxEnabled: false`), then append:

```tsx
describe('RestaurantInfoForm billing settings', () => {
  it('renders the GST rate and bill footer from the profile', async () => {
    mocks.getRestaurantProfile.mockResolvedValue(profileRow);
    render(<RestaurantInfoForm />);
    expect(await screen.findByLabelText(/gst rate/i)).toHaveValue(12);
    expect(screen.getByLabelText(/bill footer/i)).toHaveValue('Visit again');
  });

  it('saves gstRate and billFooter on submit', async () => {
    mocks.getRestaurantProfile.mockResolvedValue(profileRow);
    mocks.saveRestaurantProfile.mockResolvedValue({ success: true });
    render(<RestaurantInfoForm />);
    await screen.findByLabelText(/gst rate/i);
    fireEvent.change(screen.getByLabelText(/bill footer/i), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(mocks.saveRestaurantProfile).toHaveBeenCalled());
    const payload = mocks.saveRestaurantProfile.mock.calls[0][0];
    expect(payload.gstRate).toBe(12);
    expect(payload.billFooter).toBe('Hello');
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/tests/unit/actions/restaurantProfileActions.test.ts src/tests/unit/components/RestaurantInfoForm.test.tsx`
Expected: FAIL (`gstRate` undefined; `gst rate` label not found).

- [ ] **Step 3: Update `restaurantProfileActions.ts`**

Add to `RestaurantProfileData` (after `iso_license: string;`): `gstRate: number; billFooter: string;`
Add to `EMPTY_PROFILE`: `gstRate: 5, billFooter: '',`

Add `gstRate?: number; billFooter?: string;` to the `validateProfile` input type and to the `saveRestaurantProfile` input type.

Insert immediately before `return { valid: true, ... }` in `validateProfile`:

```ts
  const gstRate = typeof input.gstRate === 'number' && Number.isFinite(input.gstRate) ? input.gstRate : 5;
  if (gstRate <= 0 || gstRate > 100) {
    return { valid: false, error: 'gstRate must be between 1 and 100' };
  }

  const billFooter = (input.billFooter ?? '').trim();
  if (billFooter.length > 120) {
    return { valid: false, error: 'billFooter must be at most 120 characters' };
  }
```

Add `gstRate, billFooter,` to the returned `normalized` object.

Extend the `getRestaurantProfile` select (line 160) with `, gst_rate, bill_footer` and the returned `data` object (lines 178-190) with:

```ts
        gstRate: Number(data.gst_rate ?? 5),
        billFooter: data.bill_footer ?? '',
```

Extend the `saveRestaurantProfile` upsert payload (lines 238-255) with:

```ts
        gst_rate: f.gstRate,
        bill_footer: f.billFooter === '' ? null : f.billFooter,
```

- [ ] **Step 4: Update `RestaurantInfoForm.tsx`**

Add state next to `taxEnabled`:

```tsx
  const [gstRate, setGstRate] = useState(5);
  const [billFooter, setBillFooter] = useState('');
```

Add to the `applyProfile` signature: `gstRate?: number; billFooter?: string;` and its body: `setGstRate(data.gstRate ?? 5); setBillFooter(data.billFooter ?? '');`
Add `gstRate?: number; billFooter?: string;` to both inline cast types (the `useEffect` and post-save calls).
Add to the `handleSubmit` payload: `gstRate, billFooter,`

Insert these two fields immediately after the GST-breakup checkbox label (line ~279):

```tsx
          <label className="block text-xs font-bold uppercase text-slate-500">
            GST rate % <span className="normal-case font-medium">(used for the printed tax split)</span>
            <input
              aria-label="GST rate"
              type="number"
              min={1}
              max={100}
              value={gstRate}
              onChange={(e) => setGstRate(Number(e.target.value))}
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
            />
          </label>

          <label className="block text-xs font-bold uppercase text-slate-500">
            Bill footer <span className="normal-case font-medium">(optional)</span>
            <input
              aria-label="Bill footer"
              type="text"
              value={billFooter}
              maxLength={120}
              onChange={(e) => setBillFooter(e.target.value)}
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
            />
          </label>
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npx vitest run src/tests/unit/actions/restaurantProfileActions.test.ts src/tests/unit/components/RestaurantInfoForm.test.tsx`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/app/actions/restaurantProfileActions.ts src/components/admin/RestaurantInfoForm.tsx src/tests/unit/actions/restaurantProfileActions.test.ts src/tests/unit/components/RestaurantInfoForm.test.tsx
git commit -m "feat(billing): editable GST rate + bill footer in restaurant settings"
```

---

### Task 6: Verification

**Files:** none (verification only).

- [ ] **Step 1: Targeted unit tests**

Run: `npx vitest run src/tests/unit/printer/electronPrint.test.ts src/tests/unit/actions/printActions.test.ts src/tests/unit/actions/restaurantProfileActions.test.ts src/tests/unit/components/RestaurantInfoForm.test.tsx src/tests/unit/printing/client.test.ts src/tests/unit/migrations/restaurantProfileBillingSettings.test.ts src/tests/unit/migrations/runnerCoverage.test.ts`
Expected: all PASS.

- [ ] **Step 2: Confirm the KOT is untouched**

Run: `npx vitest run src/tests/unit/printer/electronPrint.test.ts -t "buildKOT"`
Expected: PASS (KOT still prints `KOT #142` + `Delivery` + item name/qty, no prices).

- [ ] **Step 3: Lint + build (Tier 2)**

Run: `npm run lint && npm run build`
Expected: lint clean, production build succeeds.

- [ ] **Step 4: Confirm display-only + no ordering changes**

Run: `git diff --name-only` and confirm `src/app/actions/orderActions.ts`, `src/lib/offers.ts`, `src/lib/pricing.ts` are **not** modified. The bill's `GRAND TOTAL` uses `orders.total_amount` verbatim (asserted in Task 3 Step 1), so billing stays display-only.

- [ ] **Step 5: Full suite at session end (Tier 3)**

Run: `npm run lint && npm run test && npm run build`
Expected: all green.

---

## Verification Criteria (Goal-Session Success)

Acceptance criteria for the goal session. Every criterion is **behavioral**: it drives the *real* module (`electron/printer/bill.js`, `billMath.js`, the real server action, the real form) while mocking only external I/O (printer stub, `supabaseAdmin`, toast). It asserts on the actual emitted printer lines / persisted payload — never on "a function was called".

**Not criteria (these gate, they do not prove):** `npm run lint` / `npm run build` exiting 0; a test file existing; a snapshot with no explicit assertions; a test that only proves a mock returns what the test fed it; `expect(true)`-style smoke.

Run VC-1..VC-10 with:
`npx vitest run src/tests/unit/printer/electronPrint.test.ts src/tests/unit/actions/printActions.test.ts src/tests/unit/actions/restaurantProfileActions.test.ts src/tests/unit/components/RestaurantInfoForm.test.tsx src/tests/unit/migrations/restaurantProfileBillingSettings.test.ts`

- [ ] **VC-1 — Taxed bill renders as a TAX INVOICE.** Feed the fixture `dto` (`taxEnabled:true`, `gstRate:5`, `gstin` set) into real `buildBill(printerStub, dto)`. Emitted calls contain `println:TAX INVOICE`, `Taxable Value … 479.00`, `CGST 2.5% … 11.41`, `SGST 2.5% … 11.40`, `GRAND TOTAL … Rs. 499.00`. Missing title or arithmetically different labels = fail (not "a string printed").
- [ ] **VC-2 — Untaxed bill degrades to RECEIPT on the same code path.** Same dto with `restaurant.taxEnabled:false` → `println:RECEIPT` present; **no** emitted line contains `CGST`, `SGST`, or `Taxable Value`; `GRAND TOTAL` still `Rs. 499.00`.
- [ ] **VC-3 — GST rate flows, not hard-coded.** `computeBillMath({itemsSubtotal:112, deliveryFee:0, totalAmount:112, taxEnabled:true, gstRate:12})` → `taxTotal 12`, `cgst 6`, `sgst 6`, `base 100`; `buildBill` at gstRate 12 emits `CGST 6%` / `SGST 6%` and `Taxable Value … 112.00`. Proves profile → DTO → math → label wiring.
- [ ] **VC-4 — Printed total reconciles with the stored order total (printed == code).** Invariant: `abs(base + taxTotal + deliveryFee + roundOff − totalAmount) < 0.01` for the fixture and for the 12% case; `GRAND TOTAL`'s value string equals `money(dto.totalAmount)` exactly.
- [ ] **VC-5 — No COD, no PAID stamp, ever.** `buildBill` run with `paymentMethod:'online'` and with `'cod'` → both emit `println:Paid Online`; no emitted line equals `println:PAID`; no line includes `Cash on Delivery`.
- [ ] **VC-6 — Every variable line is data-driven (the adaptability requirement).** With `gstin/fssaiLicense/phone/address/billFooter` all empty → no emitted line contains `GSTIN`, `FSSAI`, `Ph:`, or the empty address, and the footer equals `Thanks & Visit Again !!!`; nothing throws (fresh-install path). With those values set → each line present with the exact value.
- [ ] **VC-7 — Item lines carry qty, name and money.** `1 x Chicken Chilli Dry` and `2 x Butter Naan` emitted; Butter Naan amount `80.00` (= 40×2); every item/row line is ≤ 48 chars.
- [ ] **VC-8 — Settings round-trip persists and reads back.** `saveRestaurantProfile({…valid, gstRate:12, billFooter:'Visit'})` → mocked upsert receives `gst_rate:12`, `bill_footer:'Visit'`; empty footer → `bill_footer:null`; get on a row with `gst_rate:12,bill_footer:'Hi'` → `gstRate:12,billFooter:'Hi'`; get on a row missing the columns → `gstRate:5,billFooter:''`. Rejections: `gstRate:101` and a 121-char footer return `{success:false}` and never call `db.from`.
- [ ] **VC-9 — DB → DTO integration through the action.** Given a mocked `restaurant_profile` row `{gstin, fssai_license, gst_rate:12, bill_footer:'Hi', tax_enabled:true}`, `getOrderForPrint` returns matching `restaurant.fssaiLicense/gstRate/billFooter`; missing profile → defaults `''`, `5`, `''`, `false` without throwing.
- [ ] **VC-10 — Admin form reflects and submits config.** Rendered with profile `{gstRate:12, billFooter:'Visit again'}` → inputs show `12` and `Visit again`; on submit the payload carries the edited values.
- [ ] **VC-11 — No regressions outside billing.** `buildKOT` still emits `KOT #142`, `Delivery`, item names/qty, no prices; `npm run build` succeeds; `git diff --name-only` shows no change to `orderActions.ts` / `offers.ts` / `pricing.ts`; the new migration is listed in `apply_migrations.mjs` (`runnerCoverage` green).

**Evidence per VC:** the vitest test name, the red-before/green-after transition (test fails against current code, passes after the task's implementation), and a one-line excerpt of the emitted lines or payload captured in the test output.

## Self-Review

**Spec coverage**
- Petpooja layout (`TAX INVOICE`, FSSAI, `Qty x Item`, Taxable Value, GSTIN, no COD/PAID stamp) → Task 3.
- No COD: bill always prints `Paid Online`; a test asserts `Cash on Delivery`/`PAID` never appear → Task 3.
- Adaptability (printed follows config/data): mode from `tax_enabled`, rate from `gst_rate`, footer from `bill_footer`, and GSTIN/FSSAI/phone/address lines print only when the underlying value exists → Tasks 1, 3, 4, 5.
- Editable GST rate (was hard-coded 5%) → Tasks 2, 5.
- KOT unchanged → Global Constraints + Task 6 Step 2.
- Ordering code untouched / server-authoritative totals → Global Constraints + Task 6 Step 4.

**Placeholder scan:** No TBD/TODO; every code step shows full code.

**Type consistency:** `gstRate` is a `number` across `PrintRestaurant`, `RestaurantProfileData`, and the actions (`numeric` → `Number(...)`). `billFooter` is a `string` (DB `text` → `?? ''`, stored `null` when empty). `taxEnabled` keeps its existing name/type everywhere. `itemLine` is exported from `bill.js` and used only there.

**Follow-ups (out of scope, noted):** 3-way tax modes (registered/composition/unregistered) + Bill of Supply wording; `show_phone`/`show_address` toggles; per-FY gap-free invoice serial (currently `#friendly_id`); amount-in-words; digital bill fallback for printerless restaurants.
