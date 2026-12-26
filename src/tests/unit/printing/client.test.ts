import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getOrderForPrint: vi.fn() }));
vi.mock('@/app/actions/printActions', () => mocks);

import { printReceipt, canPrint, PRINT_SKIPPED } from '@/lib/printing/client';

const dto = { orderNo: '#1', items: [] };

beforeEach(() => {
  mocks.getOrderForPrint.mockReset();
  // @ts-expect-error test cleanup of injected global
  delete window.electronAPI;
});

describe('printReceipt bridge', () => {
  it('returns PRINT_SKIPPED and never fetches the DTO in a plain browser', async () => {
    const res = await printReceipt('kot', 'order-1');
    expect(res).toEqual({ ok: false, error: PRINT_SKIPPED });
    expect(mocks.getOrderForPrint).not.toHaveBeenCalled();
    expect(canPrint()).toBe(false);
  });

  it.each(['bill', 'kot'] as const)('loads a %s DTO and forwards it to Electron', async (kind) => {
    const api = { printReceipt: vi.fn().mockResolvedValue({ ok: true }) };
    // @ts-expect-error test injection
    window.electronAPI = api;
    mocks.getOrderForPrint.mockResolvedValue({ success: true, data: dto });

    const res = await printReceipt(kind, 'order-1');
    expect(res).toEqual({ ok: true });
    expect(mocks.getOrderForPrint).toHaveBeenCalledWith('order-1', kind);
    expect(api.printReceipt).toHaveBeenCalledWith(kind, dto);
    expect(canPrint()).toBe(true);
  });

  it('surfaces DTO fetch failures', async () => {
    const api = { printReceipt: vi.fn() };
    // @ts-expect-error test injection
    window.electronAPI = api;
    mocks.getOrderForPrint.mockResolvedValue({ success: false, error: 'Order not found' });

    const res = await printReceipt('kot', 'order-1');
    expect(res).toEqual({ ok: false, error: 'Order not found' });
    expect(api.printReceipt).not.toHaveBeenCalled();
  });
});
