import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: db.from } }));
vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import { resolveWebhookEventTenantId } from '@/lib/webhookTenant';
import type { RazorpayWebhookEvent } from '@/lib/webhookHandlers';

type Lookup = { data: { restaurant_id?: string | null } | null; error: { message: string } | null };

function mockLookups(byColumn: Record<string, Lookup>): void {
  db.from.mockImplementation(() => ({
    select: () => ({
      eq: (column: string) => ({
        maybeSingle: async () => byColumn[column] ?? { data: null, error: null },
      }),
    }),
  }));
}

const captured = {
  event: 'payment.captured',
  payload: { payment: { entity: { id: 'pay_1', order_id: 'rzp_order_1' } } },
} as unknown as RazorpayWebhookEvent;

const refund = {
  event: 'refund.processed',
  payload: { refund: { entity: { id: 'rf_1', payment_id: 'pay_1' } } },
} as unknown as RazorpayWebhookEvent;

beforeEach(() => {
  db.from.mockReset();
});

describe('resolveWebhookEventTenantId', () => {
  it('resolves the tenant from the payment order id', async () => {
    mockLookups({ razorpay_order_id: { data: { restaurant_id: 'tenant-B' }, error: null } });

    await expect(resolveWebhookEventTenantId(captured)).resolves.toBe('tenant-B');
  });

  it('resolves the tenant from the payment id for refund events', async () => {
    mockLookups({ razorpay_payment_id: { data: { restaurant_id: 'tenant-A' }, error: null } });

    await expect(resolveWebhookEventTenantId(refund)).resolves.toBe('tenant-A');
  });

  it('falls back to the payment id when the order id is not stored', async () => {
    mockLookups({
      razorpay_order_id: { data: null, error: null },
      razorpay_payment_id: { data: { restaurant_id: 'tenant-A' }, error: null },
    });

    await expect(resolveWebhookEventTenantId(captured)).resolves.toBe('tenant-A');
  });

  it('returns null for an unknown order', async () => {
    mockLookups({});
    await expect(resolveWebhookEventTenantId(captured)).resolves.toBeNull();
  });

  it('returns null when the lookup errors', async () => {
    mockLookups({
      razorpay_order_id: { data: null, error: { message: 'db down' } },
      razorpay_payment_id: { data: null, error: { message: 'db down' } },
    });
    await expect(resolveWebhookEventTenantId(captured)).resolves.toBeNull();
  });

  it('returns null for events with no order reference', async () => {
    const empty = { event: 'payment.captured', payload: {} } as unknown as RazorpayWebhookEvent;
    await expect(resolveWebhookEventTenantId(empty)).resolves.toBeNull();
    expect(db.from).not.toHaveBeenCalled();
  });
});
