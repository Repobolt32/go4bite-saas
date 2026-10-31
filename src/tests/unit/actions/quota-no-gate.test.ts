import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (rel: string) => readFileSync(resolve(process.cwd(), rel), 'utf8');

describe('quota never gates order placement (credit-system.md Rule 1)', () => {
  it('orderActions.ts has no quota/usage/plan references', () => {
    const src = read('src/app/actions/orderActions.ts');
    expect(src).not.toMatch(/getMonthlyUsage|usageActions|included_orders|overage|plan_id/);
  });

  it('CheckoutForm.tsx has no quota/usage references', () => {
    const src = read('src/components/CheckoutForm.tsx');
    expect(src).not.toMatch(/getMonthlyUsage|usageActions|included_orders/);
  });

  it('orderActions.ts never imports the usage module', () => {
    const src = read('src/app/actions/orderActions.ts');
    expect(src).not.toMatch(/from ['"]@\/app\/actions\/usageActions['"]/);
  });
});
