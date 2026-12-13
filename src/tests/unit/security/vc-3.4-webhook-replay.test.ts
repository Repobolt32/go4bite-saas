// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockValidateWebhookSignature: vi.fn(() => true),
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockPaymentsFetch: vi.fn(() =>
    Promise.resolve({ id: 'pay_replay_1', status: 'captured', amount: 45000, amount_refunded: 0 })
  ),
}));

vi.mock('razorpay', () => ({
  default: { validateWebhookSignature: mocks.mockValidateWebhookSignature },
}));

vi.mock('@/lib/razorpayCredentials', () => ({
  PaymentTenantError: class PaymentTenantError extends Error {},
  getDeploymentTenantId: vi.fn(async () => 'tenant-1'),
  resolveRazorpayCredentials: vi.fn(async () => ({
    keyId: 'rzp_test_x',
    keySecret: 'secret',
    webhookSecret: 'whsec_test',
  })),
}));

vi.mock('@/lib/razorpay', () => ({
  getRazorpayClient: vi.fn(async () => ({ payments: { fetch: mocks.mockPaymentsFetch } })),
}));

vi.mock('@/lib/webhookTenant', () => ({
  resolveWebhookPathTenant: vi.fn(async () => ({
    id: 'tenant-1',
    slug: 'spice-garden',
    name: 'Spice Garden',
    status: 'active',
    timezone: 'UTC',
    currency: 'INR',
  })),
  lookupWebhookOrder: vi.fn(async () => ({ kind: 'found', restaurantId: 'tenant-1' })),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.mockFrom, rpc: mocks.mockRpc },
}));

vi.mock('@/lib/rateLimit', () => ({
  rateLimit: vi.fn(() => ({ allowed: true, remaining: 29 })),
}));

vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { POST } from '@/app/api/webhook/razorpay/route';
import { NextRequest } from 'next/server';

const capturedEvent = {
  event: 'payment.captured',
  payload: {
    payment: { entity: { id: 'pay_replay_1', order_id: 'rzp_replay_1' } },
  },
};

function createRequest(eventId: string | null) {
  const headers = new Map<string, string>([['x-razorpay-signature', 'valid-sig']]);
  if (eventId) headers.set('x-razorpay-event-id', eventId);
  return {
    text: () => Promise.resolve(JSON.stringify(capturedEvent)),
    headers,
  } as unknown as NextRequest;
}

function setupOrderMocks() {
  mocks.mockFrom.mockReset();
  const mockSingle = vi.fn().mockResolvedValue({
    data: { id: 'order-1', payment_status: 'pending', order_status: 'confirmed', cancelled_by: null, total_amount: 450, restaurant_id: 'tenant-1' },
    error: null,
  });
  const mockEqSelect = vi.fn().mockReturnValue({ single: mockSingle });
  const mockSelect = vi.fn().mockReturnValue({ eq: mockEqSelect });

  const mockNeq = vi.fn().mockResolvedValue({ error: null, count: 1 });
  const mockIn = vi.fn().mockReturnValue({ neq: mockNeq });
  const mockEq = vi.fn().mockReturnValue({ in: mockIn });
  const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });

  mocks.mockFrom
    .mockReturnValueOnce({ select: mockSelect })
    .mockReturnValueOnce({ update: mockUpdate });

  return { mockSingle, mockUpdate };
}

describe('VC-3.4: webhook events are deduplicated by x-razorpay-event-id', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockValidateWebhookSignature.mockReturnValue(true);
    mocks.mockRpc.mockImplementation(async (name: string) => {
      if (name === 'claim_webhook_event') return { data: 'claimed', error: null };
      return { data: true, error: null };
    });
  });

  it('applies a provider event at most once (duplicate replay is an idempotent 200)', async () => {
    const { mockUpdate } = setupOrderMocks();
    let claimCalls = 0;
    mocks.mockRpc.mockImplementation(async (name: string) => {
      if (name === 'claim_webhook_event') {
        claimCalls += 1;
        return { data: claimCalls === 1 ? 'claimed' : 'duplicate', error: null };
      }
      return { data: true, error: null };
    });

    const first = await POST(createRequest('evt_replay_1'));
    const second = await POST(createRequest('evt_replay_1'));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(mocks.mockRpc).toHaveBeenCalledWith('claim_webhook_event', {
      p_restaurant_id: 'tenant-1',
      p_event_id: 'evt_replay_1',
      p_event_type: 'payment.captured',
      p_payload: capturedEvent,
    });
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });

  it('fails closed when the event ledger cannot be written', async () => {
    setupOrderMocks();
    mocks.mockRpc.mockResolvedValueOnce({ data: null, error: { message: 'ledger down' } });

    const res = await POST(createRequest('evt_ledger_down'));

    expect(res.status).toBe(500);
  });

  it('does not double-process concurrent duplicate events', async () => {
    const { mockUpdate } = setupOrderMocks();
    let claims = 0;
    mocks.mockRpc.mockImplementation(async (name: string) => {
      if (name === 'claim_webhook_event') {
        claims += 1;
        return { data: claims === 1 ? 'claimed' : 'duplicate', error: null };
      }
      return { data: true, error: null };
    });

    const [a, b] = await Promise.all([
      POST(createRequest('evt_concurrent_1')),
      POST(createRequest('evt_concurrent_1')),
    ]);

    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
  });
});
