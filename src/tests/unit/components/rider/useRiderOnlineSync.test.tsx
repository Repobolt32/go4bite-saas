import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useRiderOnlineSync } from '@/components/rider/useRiderOnlineSync';

const { mockSetRiderOnline, mockLoggerWarn } = vi.hoisted(() => ({
  mockSetRiderOnline: vi.fn(),
  mockLoggerWarn: vi.fn(),
}));

vi.mock('@/app/actions/riderActions', () => ({
  setRiderOnline: (token: string, id: string, online: boolean) => mockSetRiderOnline(token, id, online),
}));

vi.mock('@/lib/logger', () => ({
  logger: { warn: mockLoggerWarn, error: vi.fn(), log: vi.fn() },
}));

describe('useRiderOnlineSync (F13)', () => {
  const rider = { token: 'tok', id: 'rider-1' };

  beforeEach(() => {
    mockSetRiderOnline.mockReset();
    localStorage.clear();
  });

  it('persists optimistic state only after a successful DB write', async () => {
    mockSetRiderOnline.mockResolvedValue({ success: true });
    const { result } = renderHook(() => useRiderOnlineSync(rider));

    await act(async () => { result.current.toggleOnline(); });

    expect(result.current.isOnline).toBe(true);
    expect(mockSetRiderOnline).toHaveBeenCalledWith('tok', 'rider-1', true);
    expect(localStorage.getItem('rider_isOnline')).toBe('true');
  });

  it('rolls back state + localStorage when the DB write fails', async () => {
    mockSetRiderOnline.mockResolvedValue({ success: false, error: 'DB down' });
    const { result } = renderHook(() => useRiderOnlineSync(rider));

    await act(async () => { result.current.toggleOnline(); });

    expect(result.current.isOnline).toBe(false);
    expect(localStorage.getItem('rider_isOnline')).toBe('false');
  });

  it('seq-guard: a stale late failure does not clobber a newer toggle', async () => {
    let resolveFirst!: (v: { success: boolean; error?: string }) => void;
    mockSetRiderOnline
      .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
      .mockResolvedValueOnce({ success: true });

    const { result } = renderHook(() => useRiderOnlineSync(rider));
    await act(async () => { result.current.toggleOnline(); });
    await act(async () => { result.current.toggleOnline(); });

    expect(result.current.isOnline).toBe(false);
    expect(localStorage.getItem('rider_isOnline')).toBe('false');

    await act(async () => { resolveFirst({ success: false, error: 'late fail' }); });
    expect(result.current.isOnline).toBe(false);
  });
});
