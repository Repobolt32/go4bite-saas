import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  mockFrom: vi.fn(),
  mockRpc: vi.fn(),
  mockSendTemplate: vi.fn(),
  mockBuildUrl: vi.fn(),
  mockRecordHeartbeat: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: {
    from: mocks.mockFrom,
    rpc: mocks.mockRpc,
  },
}));

vi.mock('@/lib/whatsapp', async () => {
  const actual = await vi.importActual<typeof import('@/lib/whatsapp')>('@/lib/whatsapp');
  return {
    ...actual,
    sendWhatsAppTemplate: mocks.mockSendTemplate,
  };
});

vi.mock('@/lib/trackingToken', async () => {
  const actual = await vi.importActual<typeof import('@/lib/trackingToken')>('@/lib/trackingToken');
  return {
    ...actual,
    buildTrackingUrl: mocks.mockBuildUrl,
  };
});

vi.mock('@/lib/cronHeartbeat', () => ({
  recordCronHeartbeat: mocks.mockRecordHeartbeat,
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { runWhatsAppOutbox } from '@/lib/whatsappOutbox';

describe('runWhatsAppOutbox (VC-2.2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('WHATSAPP_ENABLED', 'true');
    vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', '123456');
    vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'meta-token');
    vi.stubEnv('WHATSAPP_TEMPLATE_NAME', 'order_confirmation');
    vi.stubEnv('WHATSAPP_TEMPLATE_LANG', 'en');
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://resto.example.com');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('returns skipped: "not_configured" when WHATSAPP_ENABLED is not true', async () => {
    vi.stubEnv('WHATSAPP_ENABLED', 'false');
    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ skipped: 'not_configured' });
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('returns skipped: "not_configured" when required env variables are missing', async () => {
    vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', '');
    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ skipped: 'not_configured' });
    expect(mocks.mockRpc).not.toHaveBeenCalled();
  });

  it('returns zero counts when no rows are claimed', async () => {
    mocks.mockRpc.mockImplementation((rpcName: string) => {
      if (rpcName === 'claim_whatsapp_outbox') {
        return Promise.resolve({ data: [], error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 0, sent: 0, failed: 0, skipped: 0, retried: 0 });
  });

  it('claims rows and skips order if consent was withdrawn (whatsapp_opt_in === false)', async () => {
    const rowId = 'row-1';
    const orderId = 'order-1';

    mocks.mockRpc.mockImplementation((rpcName: string, _args: unknown) => {
      if (rpcName === 'claim_whatsapp_outbox') {
        return Promise.resolve({
          data: [{ id: rowId, order_id: orderId, attempts: 1, status: 'sending' }],
          error: null,
        });
      }
      if (rpcName === 'finish_whatsapp_outbox') {
        return Promise.resolve({ data: null, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    });

    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () =>
            Promise.resolve({
              data: {
                id: orderId,
                customer_phone: '+919123456789',
                whatsapp_opt_in: false, // Withdrawn
                order_status: 'confirmed',
                created_at: new Date().toISOString(),
              },
              error: null,
            }),
        }),
      }),
    });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 0, skipped: 1, retried: 0 });
    expect(mocks.mockSendTemplate).not.toHaveBeenCalled();
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: rowId,
      p_status: 'skipped',
      p_error: 'Consent withdrawn',
    });
  });

  it('skips sending for cancelled or delivered orders', async () => {
    const rowId = 'row-cancelled';
    const orderId = 'order-cancelled';

    mocks.mockRpc.mockImplementation((rpcName: string) => {
      if (rpcName === 'claim_whatsapp_outbox') {
        return Promise.resolve({
          data: [{ id: rowId, order_id: orderId, attempts: 1, status: 'sending' }],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () =>
            Promise.resolve({
              data: {
                id: orderId,
                customer_phone: '+919123456789',
                whatsapp_opt_in: true,
                order_status: 'cancelled', // Cancelled
                created_at: new Date().toISOString(),
              },
              error: null,
            }),
        }),
      }),
    });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 0, skipped: 1, retried: 0 });
    expect(mocks.mockSendTemplate).not.toHaveBeenCalled();
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: rowId,
      p_status: 'skipped',
      p_error: 'Order is cancelled',
    });
  });

  it('skips orders older than 24 hours', async () => {
    const rowId = 'row-stale';
    const orderId = 'order-stale';

    mocks.mockRpc.mockImplementation((rpcName: string) => {
      if (rpcName === 'claim_whatsapp_outbox') {
        return Promise.resolve({
          data: [{ id: rowId, order_id: orderId, attempts: 1, status: 'sending' }],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    const staleDate = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () =>
            Promise.resolve({
              data: {
                id: orderId,
                customer_phone: '+919123456789',
                whatsapp_opt_in: true,
                order_status: 'confirmed',
                created_at: staleDate,
              },
              error: null,
            }),
        }),
      }),
    });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 0, skipped: 1, retried: 0 });
    expect(mocks.mockSendTemplate).not.toHaveBeenCalled();
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: rowId,
      p_status: 'skipped',
      p_error: 'Order older than 24h',
    });
  });

  it('skips orders with invalid phone numbers', async () => {
    const rowId = 'row-bad-phone';
    const orderId = 'order-bad-phone';

    mocks.mockRpc.mockImplementation((rpcName: string) => {
      if (rpcName === 'claim_whatsapp_outbox') {
        return Promise.resolve({
          data: [{ id: rowId, order_id: orderId, attempts: 1, status: 'sending' }],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () =>
            Promise.resolve({
              data: {
                id: orderId,
                customer_phone: 'not-a-number',
                whatsapp_opt_in: true,
                order_status: 'confirmed',
                created_at: new Date().toISOString(),
              },
              error: null,
            }),
        }),
      }),
    });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 0, skipped: 1, retried: 0 });
    expect(mocks.mockSendTemplate).not.toHaveBeenCalled();
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: rowId,
      p_status: 'skipped',
      p_error: 'Invalid phone number',
    });
  });

  it('successfully sends message and finishes outbox row as sent', async () => {
    const rowId = 'row-success';
    const orderId = 'order-success';

    mocks.mockRpc.mockImplementation((rpcName: string) => {
      if (rpcName === 'claim_whatsapp_outbox') {
        return Promise.resolve({
          data: [{ id: rowId, order_id: orderId, attempts: 1, status: 'sending' }],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () =>
            Promise.resolve({
              data: {
                id: orderId,
                friendly_id: 'F-200',
                customer_name: 'Aditi Rao',
                customer_phone: '9123456789',
                whatsapp_opt_in: true,
                order_status: 'confirmed',
                total_amount: 500,
                items: [{ name: 'Thali', quantity: 1 }],
                created_at: new Date().toISOString(),
              },
              error: null,
            }),
        }),
      }),
    });

    mocks.mockBuildUrl.mockResolvedValue('https://resto.example.com/t/signed-token');
    mocks.mockSendTemplate.mockResolvedValue({
      status: 'sent',
      messageId: 'wamid.HBg12345678',
    });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 1, failed: 0, skipped: 0, retried: 0 });
    expect(mocks.mockSendTemplate).toHaveBeenCalledWith({
      to: '+919123456789',
      parameters: ['Aditi', 'F-200', 'Thali x 1', '₹500', 'https://resto.example.com/t/signed-token'],
    });
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: rowId,
      p_status: 'sent',
      p_provider_message_id: 'wamid.HBg12345678',
    });
  });

  it('marks row as failed on terminal errors (e.g. 400)', async () => {
    const rowId = 'row-terminal';
    const orderId = 'order-terminal';

    mocks.mockRpc.mockImplementation((rpcName: string) => {
      if (rpcName === 'claim_whatsapp_outbox') {
        return Promise.resolve({
          data: [{ id: rowId, order_id: orderId, attempts: 1, status: 'sending' }],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () =>
            Promise.resolve({
              data: {
                id: orderId,
                customer_phone: '+919123456789',
                whatsapp_opt_in: true,
                order_status: 'confirmed',
                total_amount: 100,
                created_at: new Date().toISOString(),
              },
              error: null,
            }),
        }),
      }),
    });

    mocks.mockBuildUrl.mockResolvedValue('https://resto.example.com/t/signed-token');
    mocks.mockSendTemplate.mockResolvedValue({
      status: 'terminal',
      error: 'HTTP 400: Invalid template name',
    });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 1, skipped: 0, retried: 0 });
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: rowId,
      p_status: 'failed',
      p_error: 'HTTP 400: Invalid template name',
    });
  });

  it('schedules retry with backoff on retryable errors (attempts < 5)', async () => {
    const rowId = 'row-retryable';
    const orderId = 'order-retryable';

    mocks.mockRpc.mockImplementation((rpcName: string) => {
      if (rpcName === 'claim_whatsapp_outbox') {
        return Promise.resolve({
          data: [{ id: rowId, order_id: orderId, attempts: 2, status: 'sending' }],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () =>
            Promise.resolve({
              data: {
                id: orderId,
                customer_phone: '+919123456789',
                whatsapp_opt_in: true,
                order_status: 'confirmed',
                total_amount: 100,
                created_at: new Date().toISOString(),
              },
              error: null,
            }),
        }),
      }),
    });

    mocks.mockBuildUrl.mockResolvedValue('https://resto.example.com/t/signed-token');
    mocks.mockSendTemplate.mockResolvedValue({
      status: 'retryable',
      error: 'HTTP 429: Too Many Requests',
    });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 0, skipped: 0, retried: 1 });
    expect(mocks.mockRpc).toHaveBeenCalledWith(
      'finish_whatsapp_outbox',
      expect.objectContaining({
        p_id: rowId,
        p_status: 'pending',
        p_error: 'HTTP 429: Too Many Requests',
        p_next_attempt_at: expect.any(String),
      })
    );
  });

  it('marks row as failed when retry limit is reached (attempts >= 5)', async () => {
    const rowId = 'row-max-retries';
    const orderId = 'order-max-retries';

    mocks.mockRpc.mockImplementation((rpcName: string) => {
      if (rpcName === 'claim_whatsapp_outbox') {
        return Promise.resolve({
          data: [{ id: rowId, order_id: orderId, attempts: 5, status: 'sending' }],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () =>
            Promise.resolve({
              data: {
                id: orderId,
                customer_phone: '+919123456789',
                whatsapp_opt_in: true,
                order_status: 'confirmed',
                total_amount: 100,
                created_at: new Date().toISOString(),
              },
              error: null,
            }),
        }),
      }),
    });

    mocks.mockBuildUrl.mockResolvedValue('https://resto.example.com/t/signed-token');
    mocks.mockSendTemplate.mockResolvedValue({
      status: 'retryable',
      error: 'HTTP 500: Meta Internal Error',
    });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 1, skipped: 0, retried: 0 });
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: rowId,
      p_status: 'failed',
      p_error: 'Max retry attempts reached: HTTP 500: Meta Internal Error',
    });
  });

  it('scopes outbox claim and skips cross-tenant orders when restaurantId option is given (V3.8)', async () => {
    const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const rowId = 'row-cross-tenant';
    const orderId = 'order-b';

    mocks.mockRpc.mockImplementation((rpcName: string) => {
      if (rpcName === 'claim_whatsapp_outbox') {
        return Promise.resolve({
          data: [{ id: rowId, restaurant_id: TENANT_B, order_id: orderId, attempts: 1, status: 'sending' }],
          error: null,
        });
      }
      return Promise.resolve({ data: null, error: null });
    });

    mocks.mockFrom.mockReturnValue({
      select: () => ({
        eq: () => ({
          single: () =>
            Promise.resolve({
              data: {
                id: orderId,
                restaurant_id: TENANT_B,
                customer_phone: '+919123456789',
                whatsapp_opt_in: true,
                order_status: 'confirmed',
                total_amount: 100,
                created_at: new Date().toISOString(),
              },
              error: null,
            }),
        }),
      }),
    });

    const result = await runWhatsAppOutbox(5, {
      restaurantId: TENANT_A,
      baseUrl: 'https://saas.example.com',
    });

    expect(mocks.mockRpc).toHaveBeenCalledWith('claim_whatsapp_outbox', {
      p_limit: 5,
      p_restaurant_id: TENANT_A,
    });
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 0, skipped: 1, retried: 0 });
    expect(mocks.mockSendTemplate).not.toHaveBeenCalled();
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: rowId,
      p_status: 'skipped',
      p_error: 'Tenant mismatch',
    });
  });
});
