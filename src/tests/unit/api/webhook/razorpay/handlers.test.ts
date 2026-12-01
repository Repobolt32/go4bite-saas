import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom },
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), log: vi.fn() },
}));

import { processRazorpayEvent } from '@/lib/webhookHandlers';

function missingOrderLookup() {
  const single = vi.fn().mockResolvedValue({ data: null, error: { message: 'Not found', code: 'PGRST116' } });
  const eq = vi.fn().mockReturnValue({ single });
  const select = vi.fn().mockReturnValue({ eq });
  mocks.mockFrom.mockReturnValue({ select });
}

function dbErrorLookup() {
  const single = vi.fn().mockResolvedValue({ data: null, error: { message: 'connection reset' } });
  const eq = vi.fn().mockReturnValue({ single });
  const select = vi.fn().mockReturnValue({ eq });
  mocks.mockFrom.mockReturnValue({ select });
}

describe('processRazorpayEvent ledger outcomes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('WEB-005: acks payment.failed for an unknown order and returns the reason for the ledger', async () => {
    missingOrderLookup();

    const result = await processRazorpayEvent({
      event: 'payment.failed',
      payload: { payment: { entity: { id: 'pay_unknown', order_id: 'rzp_missing' } } },
    });

    expect(result.status).toBe(200);
    expect(result.ledgerNote).toContain('rzp_missing');
  });

  it('WEB-005: keeps payment.failed retryable when the order lookup errors', async () => {
    dbErrorLookup();

    const result = await processRazorpayEvent({
      event: 'payment.failed',
      payload: { payment: { entity: { id: 'pay_unknown', order_id: 'rzp_missing' } } },
    });

    expect(result.status).toBe(500);
    expect(result.ledgerNote).toBeUndefined();
  });

  it('WEB-005: keeps payment.captured for an unknown order retryable', async () => {
    missingOrderLookup();

    const result = await processRazorpayEvent({
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_unknown', order_id: 'rzp_missing' } } },
    });

    expect(result.status).toBe(500);
    expect(result.ledgerNote).toBeUndefined();
  });

  it('WEB-012: acks an orphan refund and returns the orphan reason for the ledger', async () => {
    missingOrderLookup();

    const result = await processRazorpayEvent({
      event: 'refund.processed',
      payload: { refund: { entity: { id: 'rfnd_orphan', payment_id: 'pay_orphan', status: 'processed' } } },
    });

    expect(result.status).toBe(200);
    expect(result.ledgerNote).toContain('pay_orphan');
  });

  it('WEB-012: keeps a refund retryable when the order lookup errors', async () => {
    dbErrorLookup();

    const result = await processRazorpayEvent({
      event: 'refund.processed',
      payload: { refund: { entity: { id: 'rfnd_orphan', payment_id: 'pay_orphan', status: 'processed' } } },
    });

    expect(result.status).toBe(500);
    expect(result.ledgerNote).toBeUndefined();
  });
});
