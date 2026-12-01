import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  mockCheckCronAuth: vi.fn(),
  mockRecordHeartbeat: vi.fn(),
  mockRunOutbox: vi.fn(),
}));

vi.mock('@/lib/cronAuth', () => ({
  checkCronAuth: mocks.mockCheckCronAuth,
}));

vi.mock('@/lib/cronHeartbeat', () => ({
  recordCronHeartbeat: mocks.mockRecordHeartbeat,
}));

vi.mock('@/lib/whatsappOutbox', () => ({
  runWhatsAppOutbox: mocks.mockRunOutbox,
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    log: vi.fn(),
    error: vi.fn(),
  },
}));

import { GET } from '@/app/api/cron/whatsapp-outbox/route';

describe('/api/cron/whatsapp-outbox route (VC-2.2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rejects unauthorized cron requests', async () => {
    mocks.mockCheckCronAuth.mockReturnValue({
      ok: false,
      status: 401,
      error: 'Unauthorized',
    });

    const req = new NextRequest('https://example.com/api/cron/whatsapp-outbox');
    const res = await GET(req);

    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe('Unauthorized');
    expect(mocks.mockRunOutbox).not.toHaveBeenCalled();
  });

  it('returns 503 when CRON_SECRET is not configured', async () => {
    mocks.mockCheckCronAuth.mockReturnValue({
      ok: false,
      status: 503,
      error: 'CRON_SECRET not configured',
    });

    const req = new NextRequest('https://example.com/api/cron/whatsapp-outbox');
    const res = await GET(req);

    expect(res.status).toBe(503);
    expect(mocks.mockRunOutbox).not.toHaveBeenCalled();
  });

  it('returns 200 with skipped when WhatsApp is not configured', async () => {
    mocks.mockCheckCronAuth.mockReturnValue({ ok: true });
    mocks.mockRunOutbox.mockResolvedValue({ skipped: 'not_configured' });

    const req = new NextRequest('https://example.com/api/cron/whatsapp-outbox');
    const res = await GET(req);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({ skipped: 'not_configured' });
    expect(mocks.mockRecordHeartbeat).toHaveBeenCalledWith(
      'whatsapp-outbox',
      'skipped',
      { skipped: 'not_configured' }
    );
  });

  it('returns 200 and records ok heartbeat on successful run', async () => {
    mocks.mockCheckCronAuth.mockReturnValue({ ok: true });
    const summary = { claimed: 3, sent: 3, failed: 0, skipped: 0, retried: 0 };
    mocks.mockRunOutbox.mockResolvedValue(summary);

    const req = new NextRequest('https://example.com/api/cron/whatsapp-outbox');
    const res = await GET(req);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual(summary);
    expect(mocks.mockRecordHeartbeat).toHaveBeenCalledWith('whatsapp-outbox', 'ok', summary);
  });

  it('records error heartbeat when run had failures and zero sent', async () => {
    mocks.mockCheckCronAuth.mockReturnValue({ ok: true });
    const summary = { claimed: 2, sent: 0, failed: 2, skipped: 0, retried: 0 };
    mocks.mockRunOutbox.mockResolvedValue(summary);

    const req = new NextRequest('https://example.com/api/cron/whatsapp-outbox');
    const res = await GET(req);

    expect(res.status).toBe(200);
    expect(mocks.mockRecordHeartbeat).toHaveBeenCalledWith('whatsapp-outbox', 'error', summary);
  });

  it('returns 500 and records error heartbeat when unexpected exception is thrown', async () => {
    mocks.mockCheckCronAuth.mockReturnValue({ ok: true });
    mocks.mockRunOutbox.mockRejectedValue(new Error('Fatal DB failure'));

    const req = new NextRequest('https://example.com/api/cron/whatsapp-outbox');
    const res = await GET(req);

    expect(res.status).toBe(500);
    expect(mocks.mockRecordHeartbeat).toHaveBeenCalledWith(
      'whatsapp-outbox',
      'error',
      'Fatal DB failure'
    );
  });
});
