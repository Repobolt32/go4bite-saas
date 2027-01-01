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
  return { ...actual, sendWhatsAppTemplate: mocks.mockSendTemplate };
});

vi.mock('@/lib/trackingToken', async () => {
  const actual = await vi.importActual<typeof import('@/lib/trackingToken')>('@/lib/trackingToken');
  return { ...actual, buildTrackingUrl: mocks.mockBuildUrl };
});

vi.mock('@/lib/cronHeartbeat', () => ({
  recordCronHeartbeat: mocks.mockRecordHeartbeat,
}));

vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { runWhatsAppOutbox } from '@/lib/whatsappOutbox';

const TENANT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROW_ID = 'row-alert-1';
const ORDER_ID = 'order-alert-1';

interface Fixture {
  order?: Record<string, unknown> | null;
  settings?: Record<string, unknown> | null;
  restaurant?: Record<string, unknown> | null;
  eventType?: string;
  attempts?: number;
  rowTenantId?: string | null;
}

function installMocks(fixture: Fixture) {
  const order = {
    id: ORDER_ID,
    restaurant_id: TENANT,
    friendly_id: 'F-200',
    customer_name: 'Aditi Rao',
    customer_phone: '9123456789',
    whatsapp_opt_in: true,
    order_status: 'out_for_delivery',
    total_amount: 500,
    items: [{ name: 'Thali', quantity: 1 }],
    created_at: new Date().toISOString(),
    ...(fixture.order ?? {}),
  };
  const restaurant = fixture.restaurant === undefined ? { slug: 'spice', status: 'active' } : fixture.restaurant;

  mocks.mockRpc.mockImplementation((rpcName: string) => {
    if (rpcName === 'claim_whatsapp_outbox') {
      return Promise.resolve({
        data: [
          {
            id: ROW_ID,
            restaurant_id: fixture.rowTenantId === undefined ? TENANT : fixture.rowTenantId,
            order_id: ORDER_ID,
            event_type: fixture.eventType ?? 'customer_unavailable_alert',
            attempts: fixture.attempts ?? 1,
            status: 'sending',
          },
        ],
        error: null,
      });
    }
    return Promise.resolve({ data: null, error: null });
  });

  mocks.mockFrom.mockImplementation((table: string) => {
    if (table === 'orders') {
      return {
        select: () => ({
          eq: () => ({
            single: () =>
              Promise.resolve(
                fixture.order === null
                  ? { data: null, error: { message: 'not found' } }
                  : { data: order, error: null },
              ),
          }),
        }),
      };
    }
    if (table === 'restaurant_settings_v2') {
      return {
        select: () => ({
          eq: () => ({
            maybeSingle: () => Promise.resolve({ data: fixture.settings ?? null, error: null }),
          }),
        }),
      };
    }
    if (table === 'restaurants') {
      return {
        select: () => ({
          eq: () => ({
            single: () => Promise.resolve({ data: restaurant, error: null }),
          }),
        }),
      };
    }
    throw new Error(`unexpected table ${table}`);
  });
}

describe('runWhatsAppOutbox urgent customer-unavailable alerts (#214)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('WHATSAPP_ENABLED', 'true');
    vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', '123456');
    vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'meta-token');
    vi.stubEnv('WHATSAPP_TEMPLATE_NAME', 'order_confirmation');
    vi.stubEnv('WHATSAPP_TEMPLATE_LANG', 'en');
    vi.stubEnv('WHATSAPP_CUSTOMER_UNAVAILABLE_TEMPLATE_NAME', 'customer_unavailable_alert');
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://resto.example.com');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('sends the urgent alert with [firstName, orderRef] and marks the row sent', async () => {
    installMocks({});
    mocks.mockSendTemplate.mockResolvedValue({ status: 'sent', messageId: 'wamid.alert' });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 1, failed: 0, skipped: 0, retried: 0 });
    expect(mocks.mockSendTemplate).toHaveBeenCalledWith({
      to: '+919123456789',
      parameters: ['Aditi', '#F-200'],
      templateName: 'customer_unavailable_alert',
      templateLang: 'en',
    });
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: ROW_ID,
      p_status: 'sent',
      p_provider_message_id: 'wamid.alert',
    });
    expect(mocks.mockBuildUrl).not.toHaveBeenCalled();
  });

  it('prefers a tenant-specific alert template override over the environment default', async () => {
    installMocks({
      settings: {
        customer_unavailable_alert_template_name: 'tenant_alert_v2',
        customer_unavailable_alert_template_lang: 'hi',
      },
    });
    mocks.mockSendTemplate.mockResolvedValue({ status: 'sent', messageId: 'wamid.alert' });

    await runWhatsAppOutbox();
    expect(mocks.mockSendTemplate).toHaveBeenCalledWith({
      to: '+919123456789',
      parameters: ['Aditi', '#F-200'],
      templateName: 'tenant_alert_v2',
      templateLang: 'hi',
    });
  });

  it('fails closed naming the env var when no alert template is configured (confirmation still allows claiming)', async () => {
    vi.stubEnv('WHATSAPP_CUSTOMER_UNAVAILABLE_TEMPLATE_NAME', '');
    installMocks({});

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 1, skipped: 0, retried: 0 });
    expect(mocks.mockSendTemplate).not.toHaveBeenCalled();
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: ROW_ID,
      p_status: 'failed',
      p_error: expect.stringContaining('WHATSAPP_CUSTOMER_UNAVAILABLE_TEMPLATE_NAME'),
    });
  });

  it('processes alerts when only the alert template is configured (no confirmation template/tracking URL needed)', async () => {
    vi.stubEnv('WHATSAPP_TEMPLATE_NAME', '');
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', '');
    installMocks({});
    mocks.mockSendTemplate.mockResolvedValue({ status: 'sent', messageId: 'wamid.alert' });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 1, failed: 0, skipped: 0, retried: 0 });
    expect(mocks.mockBuildUrl).not.toHaveBeenCalled();
  });

  it('keeps confirmation rows pending (not dropped) when only the alert template is configured', async () => {
    vi.stubEnv('WHATSAPP_TEMPLATE_NAME', '');
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', '');
    installMocks({ eventType: 'order_confirmation', order: { order_status: 'confirmed' } });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 0, skipped: 1, retried: 0 });
    expect(mocks.mockSendTemplate).not.toHaveBeenCalled();
    expect(mocks.mockRpc).toHaveBeenCalledWith(
      'finish_whatsapp_outbox',
      expect.objectContaining({
        p_id: ROW_ID,
        p_status: 'pending',
        p_error: 'Confirmation template configuration not available',
        p_next_attempt_at: expect.any(String),
      }),
    );
  });

  it('skips the alert when consent was withdrawn', async () => {
    installMocks({ order: { whatsapp_opt_in: false } });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 0, skipped: 1, retried: 0 });
    expect(mocks.mockSendTemplate).not.toHaveBeenCalled();
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: ROW_ID,
      p_status: 'skipped',
      p_error: 'Consent withdrawn',
    });
  });

  it('skips the alert when the order was delivered or cancelled', async () => {
    installMocks({ order: { order_status: 'delivered' } });
    const delivered = await runWhatsAppOutbox();
    expect(delivered).toEqual({ claimed: 1, sent: 0, failed: 0, skipped: 1, retried: 0 });
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: ROW_ID,
      p_status: 'skipped',
      p_error: 'Order is delivered',
    });

    vi.clearAllMocks();
    installMocks({ order: { order_status: 'cancelled' } });
    const cancelled = await runWhatsAppOutbox();
    expect(cancelled).toEqual({ claimed: 1, sent: 0, failed: 0, skipped: 1, retried: 0 });
    expect(mocks.mockSendTemplate).not.toHaveBeenCalled();
  });

  it('skips the alert when the tenant is inactive or missing', async () => {
    installMocks({ restaurant: { slug: 'spice', status: 'suspended' } });
    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 0, skipped: 1, retried: 0 });
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: ROW_ID,
      p_status: 'skipped',
      p_error: 'Tenant unavailable',
    });
  });

  it('schedules a retry with backoff on a retryable alert send failure', async () => {
    installMocks({ attempts: 2 });
    mocks.mockSendTemplate.mockResolvedValue({ status: 'retryable', error: 'HTTP 429' });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 0, skipped: 0, retried: 1 });
    expect(mocks.mockRpc).toHaveBeenCalledWith(
      'finish_whatsapp_outbox',
      expect.objectContaining({ p_id: ROW_ID, p_status: 'pending', p_error: 'HTTP 429' }),
    );
  });

  it('marks a terminal alert send failure as failed', async () => {
    installMocks({});
    mocks.mockSendTemplate.mockResolvedValue({ status: 'terminal', error: 'HTTP 400: bad template' });

    const result = await runWhatsAppOutbox();
    expect(result).toEqual({ claimed: 1, sent: 0, failed: 1, skipped: 0, retried: 0 });
    expect(mocks.mockRpc).toHaveBeenCalledWith('finish_whatsapp_outbox', {
      p_id: ROW_ID,
      p_status: 'failed',
      p_error: 'HTTP 400: bad template',
    });
  });
});
