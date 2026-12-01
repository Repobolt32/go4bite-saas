import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  normalizePhoneNumber,
  buildWhatsAppOrderParameters,
  sendWhatsAppTemplate,
} from '@/lib/whatsapp';

describe('normalizePhoneNumber', () => {
  it('returns valid E.164 phone numbers unchanged', () => {
    expect(normalizePhoneNumber('+919123456789')).toBe('+919123456789');
    expect(normalizePhoneNumber('+14155552671')).toBe('+14155552671');
    expect(normalizePhoneNumber('+447911123456')).toBe('+447911123456');
  });

  it('prepends default country code to 10-digit numbers', () => {
    expect(normalizePhoneNumber('9123456789')).toBe('+919123456789');
  });

  it('strips leading zeros before prepending country code', () => {
    expect(normalizePhoneNumber('09123456789')).toBe('+919123456789');
  });

  it('strips spaces, hyphens, dots, and parentheses', () => {
    expect(normalizePhoneNumber(' (912) 345-6789 ')).toBe('+919123456789');
    expect(normalizePhoneNumber('+91 9123-456.789')).toBe('+919123456789');
  });

  it('honors explicitly provided country code', () => {
    expect(normalizePhoneNumber('5551234567', '+1')).toBe('+15551234567');
    expect(normalizePhoneNumber('5551234567', '1')).toBe('+15551234567');
  });

  it('returns null for invalid numbers', () => {
    expect(normalizePhoneNumber(null)).toBeNull();
    expect(normalizePhoneNumber(undefined)).toBeNull();
    expect(normalizePhoneNumber('')).toBeNull();
    expect(normalizePhoneNumber('   ')).toBeNull();
    expect(normalizePhoneNumber('123')).toBeNull(); // too short for E.164
    expect(normalizePhoneNumber('abc123456789')).toBeNull();
    expect(normalizePhoneNumber('+0123456789')).toBeNull(); // invalid country code starting with 0
  });
});

describe('buildWhatsAppOrderParameters', () => {
  const baseOrder = {
    id: '123e4567-e89b-12d3-a456-426614174000',
    friendly_id: 'F-1001',
    customer_name: 'Rahul Sharma',
    total_amount: 349.5,
    items: [
      { name: 'Paneer Butter Masala', quantity: 1 },
      { name: 'Butter Naan', quantity: 2 },
    ],
  };

  it('builds exact 5 positional body parameters', () => {
    const trackingUrl = 'https://example.com/t/sample-jwt-token';
    const params = buildWhatsAppOrderParameters(baseOrder, trackingUrl);

    expect(params).toHaveLength(5);
    expect(params[0]).toBe('Rahul'); // First name
    expect(params[1]).toBe('F-1001'); // Order ref
    expect(params[2]).toBe('Paneer Butter Masala x 1, Butter Naan x 2'); // Items summary
    expect(params[3]).toBe('₹349.50'); // Total INR
    expect(params[4]).toBe(trackingUrl); // Tracking link
  });

  it('falls back to "there" when customer name is missing or empty', () => {
    const params = buildWhatsAppOrderParameters(
      { ...baseOrder, customer_name: '' },
      'https://example.com/t/token'
    );
    expect(params[0]).toBe('there');

    const paramsNull = buildWhatsAppOrderParameters(
      { ...baseOrder, customer_name: null },
      'https://example.com/t/token'
    );
    expect(paramsNull[0]).toBe('there');
  });

  it('falls back to last 6 chars uppercase when friendly_id is missing', () => {
    const params = buildWhatsAppOrderParameters(
      { ...baseOrder, friendly_id: null },
      'https://example.com/t/token'
    );
    expect(params[1]).toBe('174000');
  });

  it('handles stringified items JSON correctly', () => {
    const params = buildWhatsAppOrderParameters(
      {
        ...baseOrder,
        items: JSON.stringify([{ name: 'Biryani', quantity: 1 }]),
      },
      'https://example.com/t/token'
    );
    expect(params[2]).toBe('Biryani x 1');
  });

  it('truncates item summary exceeding 200 characters', () => {
    const manyItems = Array.from({ length: 25 }, (_, i) => ({
      name: `Special Long Item Name Number ${i}`,
      quantity: 1,
    }));
    const params = buildWhatsAppOrderParameters(
      { ...baseOrder, items: manyItems },
      'https://example.com/t/token'
    );
    expect(params[2].length).toBeLessThanOrEqual(200);
    expect(params[2]).toMatch(/\.\.\.$/);
  });

  it('does not leak delivery codes, full phone numbers, or addresses in parameters', () => {
    const orderWithSensitives = {
      ...baseOrder,
      delivery_address: '123 Secret Street, Secret Apartment',
      customer_phone: '+919999999999',
      delivery_code: '123456',
    };
    const params = buildWhatsAppOrderParameters(
      orderWithSensitives,
      'https://example.com/t/token'
    );
    const joined = params.join(' ');
    expect(joined).not.toContain('Secret Street');
    expect(joined).not.toContain('+919999999999');
    expect(joined).not.toContain('123456');
  });
});

describe('sendWhatsAppTemplate', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', 'test-phone-id');
    vi.stubEnv('WHATSAPP_ACCESS_TOKEN', 'test-access-token');
    vi.stubEnv('WHATSAPP_TEMPLATE_NAME', 'order_confirmation');
    vi.stubEnv('WHATSAPP_TEMPLATE_LANG', 'en');
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.unstubAllEnvs();
  });

  it('returns terminal error when required config is missing', async () => {
    vi.stubEnv('WHATSAPP_PHONE_NUMBER_ID', '');
    const res = await sendWhatsAppTemplate({
      to: '+919123456789',
      parameters: ['Rahul', 'REF1', 'Items', '₹100', 'https://track.link'],
    });
    expect(res.status).toBe('terminal');
    expect(res.error).toContain('Missing required WhatsApp configuration');
  });

  it('dispatches correct Meta Cloud API request structure', async () => {
    let capturedUrl = '';
    let capturedHeaders: HeadersInit | undefined;
    let capturedBody: Record<string, unknown> | undefined;

    globalThis.fetch = vi.fn().mockImplementation(async (url, init) => {
      capturedUrl = String(url);
      capturedHeaders = init?.headers;
      capturedBody = JSON.parse(String(init?.body));
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [{ id: 'wamid.HBgTEST123' }] }),
      };
    });

    const params: [string, string, string, string, string] = [
      'Rahul',
      'REF1',
      'Pizza x 1',
      '₹250',
      'https://resto.com/t/abc',
    ];

    const res = await sendWhatsAppTemplate({
      to: '+919123456789',
      parameters: params,
    });

    expect(res.status).toBe('sent');
    if (res.status === 'sent') {
      expect(res.messageId).toBe('wamid.HBgTEST123');
    }

    expect(capturedUrl).toBe('https://graph.facebook.com/v23.0/test-phone-id/messages');
    expect(capturedHeaders).toEqual({
      Authorization: 'Bearer test-access-token',
      'Content-Type': 'application/json',
    });
    expect(capturedBody).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '+919123456789',
      type: 'template',
      template: {
        name: 'order_confirmation',
        language: { code: 'en' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: 'Rahul' },
              { type: 'text', text: 'REF1' },
              { type: 'text', text: 'Pizza x 1' },
              { type: 'text', text: '₹250' },
              { type: 'text', text: 'https://resto.com/t/abc' },
            ],
          },
        ],
      },
    });
  });

  it('classifies 429 and 5xx as retryable', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: async () => ({ error: { message: 'Rate limit hit' } }),
    });

    const res429 = await sendWhatsAppTemplate({
      to: '+919123456789',
      parameters: ['Rahul', 'REF1', 'Items', '₹100', 'https://track.link'],
    });
    expect(res429.status).toBe('retryable');

    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: { message: 'Internal Meta error' } }),
    });

    const res500 = await sendWhatsAppTemplate({
      to: '+919123456789',
      parameters: ['Rahul', 'REF1', 'Items', '₹100', 'https://track.link'],
    });
    expect(res500.status).toBe('retryable');
  });

  it('classifies 401 and 403 as terminal authError', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: { message: 'Invalid OAuth access token' } }),
    });

    const res401 = await sendWhatsAppTemplate({
      to: '+919123456789',
      parameters: ['Rahul', 'REF1', 'Items', '₹100', 'https://track.link'],
    });
    expect(res401.status).toBe('terminal');
    if (res401.status === 'terminal') {
      expect(res401.authError).toBe(true);
    }
  });

  it('classifies client 400 as terminal error without retry', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: { message: 'Template does not exist' } }),
    });

    const res400 = await sendWhatsAppTemplate({
      to: '+919123456789',
      parameters: ['Rahul', 'REF1', 'Items', '₹100', 'https://track.link'],
    });
    expect(res400.status).toBe('terminal');
    if (res400.status === 'terminal') {
      expect(res400.authError).toBeUndefined();
    }
  });

  it('classifies timeout as retryable', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new DOMException('Timeout', 'TimeoutError'));

    const res = await sendWhatsAppTemplate({
      to: '+919123456789',
      parameters: ['Rahul', 'REF1', 'Items', '₹100', 'https://track.link'],
    });
    expect(res.status).toBe('retryable');
    expect(res.error).toContain('timed out');
  });
});
