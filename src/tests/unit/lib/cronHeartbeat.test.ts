import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  upsert: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: vi.fn(() => ({ upsert: mocks.upsert })) },
}));
vi.mock('@/lib/logger', () => ({
  logger: { warn: mocks.warn, error: vi.fn(), log: vi.fn() },
}));

import { recordCronHeartbeat } from '@/lib/cronHeartbeat';

describe('cron heartbeat (P20)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('upserts the last run/status for a cron', async () => {
    mocks.upsert.mockResolvedValue({ error: null });
    await recordCronHeartbeat('recover-refunds', 'ok', { recovered: 1 });
    expect(mocks.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'recover-refunds', last_status: 'ok' }),
      { onConflict: 'name' },
    );
  });

  it('never throws when the heartbeat write fails (bookkeeping cannot break money crons)', async () => {
    mocks.upsert.mockRejectedValue(new Error('db down'));
    await expect(recordCronHeartbeat('recover-refunds', 'error', 'boom')).resolves.toBeUndefined();
    expect(mocks.warn).toHaveBeenCalled();
  });
});
