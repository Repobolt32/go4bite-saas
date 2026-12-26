// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  mintPickupCode: vi.fn(),
  decryptPickupOtp: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: mocks.from },
}));

vi.mock('@/lib/pickupCode', () => ({
  mintPickupCode: mocks.mintPickupCode,
}));

vi.mock('@/lib/pickupOtp', () => ({
  decryptPickupOtp: mocks.decryptPickupOtp,
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: mocks.loggerError, warn: vi.fn(), log: vi.fn() },
}));

import { readOrderPickupCode, readRiderInfoById } from '@/lib/ownerOrderDetailsRead';

const ORDER_ID = '11111111-2222-4333-8444-555555555555';
const RIDER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OTHER_RIDER_ID = '99999999-8888-4777-8666-555555555555';

type ChainCall = [string, ...unknown[]];
interface ChainResult {
  data: unknown;
  error: { message: string } | null;
}
interface Chain {
  calls: ChainCall[];
  select: (...args: unknown[]) => Chain;
  eq: (...args: unknown[]) => Chain;
  single: () => Promise<ChainResult>;
  maybeSingle: () => Promise<ChainResult>;
}

function makeChain(result: ChainResult): Chain {
  const calls: ChainCall[] = [];
  const api: Chain = {
    calls,
    select: (...args) => {
      calls.push(['select', ...args]);
      return api;
    },
    eq: (...args) => {
      calls.push(['eq', ...args]);
      return api;
    },
    single: () => {
      calls.push(['single']);
      return Promise.resolve(result);
    },
    maybeSingle: () => {
      calls.push(['maybeSingle']);
      return Promise.resolve(result);
    },
  };
  return api;
}

describe('ownerOrderDetailsRead', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.decryptPickupOtp.mockReturnValue('638291');
    mocks.mintPickupCode.mockResolvedValue({ success: true });
  });

  describe('readOrderPickupCode', () => {
    it('rejects invalid order UUID without querying the DB', async () => {
      const res = await readOrderPickupCode('not-a-uuid', 'tenant-a');
      expect(res).toEqual({ success: false, error: 'Invalid order ID' });
      expect(mocks.from).not.toHaveBeenCalled();
    });

    it('scopes the orders read to the path tenant and returns the decrypted active code', async () => {
      const orderChain = makeChain({
        data: { order_status: 'preparing', restaurant_id: 'tenant-a' },
        error: null,
      });
      const codeChain = makeChain({
        data: { code_enc: 'enc-pickup', closed_at: null },
        error: null,
      });
      mocks.from.mockImplementation((table: string) => {
        if (table === 'orders') return orderChain;
        if (table === 'order_pickup_codes') return codeChain;
        throw new Error(`Unexpected table ${table}`);
      });

      const res = await readOrderPickupCode(ORDER_ID, 'tenant-a');

      expect(res).toEqual({ success: true, data: { code: '638291' } });
      expect(orderChain.calls).toEqual([
        ['select', 'order_status, restaurant_id'],
        ['eq', 'id', ORDER_ID],
        ['eq', 'restaurant_id', 'tenant-a'],
        ['single'],
      ]);
      expect(codeChain.calls).toEqual([
        ['select', 'code_enc, closed_at'],
        ['eq', 'order_id', ORDER_ID],
        ['eq', 'restaurant_id', 'tenant-a'],
        ['maybeSingle'],
      ]);
      expect(mocks.decryptPickupOtp).toHaveBeenCalledWith('enc-pickup');
      expect(mocks.mintPickupCode).not.toHaveBeenCalled();
    });

    it('omits the restaurant_id filter on the apex bridge (tenantId null) and for ready orders', async () => {
      const orderChain = makeChain({
        data: { order_status: 'ready', restaurant_id: 'tenant-legacy' },
        error: null,
      });
      const codeChain = makeChain({
        data: { code_enc: 'enc-ready', closed_at: null },
        error: null,
      });
      mocks.from.mockImplementation((table: string) =>
        table === 'orders' ? orderChain : codeChain,
      );

      const res = await readOrderPickupCode(ORDER_ID, null);

      expect(res).toEqual({ success: true, data: { code: '638291' } });
      expect(orderChain.calls.some(([op, col]) => op === 'eq' && col === 'restaurant_id')).toBe(
        false,
      );
      expect(codeChain.calls.some(([op, col]) => op === 'eq' && col === 'restaurant_id')).toBe(
        false,
      );
    });

    it('returns null code for non-preparing/ready statuses without reading pickup codes', async () => {
      const orderChain = makeChain({
        data: { order_status: 'out_for_delivery', restaurant_id: 'tenant-a' },
        error: null,
      });
      mocks.from.mockImplementation((table: string) => {
        if (table === 'orders') return orderChain;
        throw new Error(`Unexpected table ${table}`);
      });

      const res = await readOrderPickupCode(ORDER_ID, 'tenant-a');

      expect(res).toEqual({ success: true, data: { code: null } });
      expect(mocks.from).toHaveBeenCalledTimes(1);
      expect(mocks.decryptPickupOtp).not.toHaveBeenCalled();
    });

    it('returns Order not found when the tenant-scoped order read misses', async () => {
      const orderChain = makeChain({ data: null, error: { message: 'no rows' } });
      mocks.from.mockReturnValue(orderChain);

      const res = await readOrderPickupCode(ORDER_ID, 'tenant-other');

      expect(res).toEqual({ success: false, error: 'Order not found' });
      expect(orderChain.calls).toContainEqual(['eq', 'restaurant_id', 'tenant-other']);
      expect(mocks.decryptPickupOtp).not.toHaveBeenCalled();
    });

    it('returns null code when the pickup code row is closed', async () => {
      const orderChain = makeChain({
        data: { order_status: 'ready', restaurant_id: 'tenant-a' },
        error: null,
      });
      const codeChain = makeChain({
        data: { code_enc: 'enc-closed', closed_at: '2026-12-18T10:00:00.000Z' },
        error: null,
      });
      mocks.from.mockImplementation((table: string) =>
        table === 'orders' ? orderChain : codeChain,
      );

      const res = await readOrderPickupCode(ORDER_ID, 'tenant-a');

      expect(res).toEqual({ success: true, data: { code: null } });
      expect(mocks.decryptPickupOtp).not.toHaveBeenCalled();
    });

    it('lazily mints a pickup code for pre-deploy orders and re-reads the row', async () => {
      const orderChain = makeChain({
        data: { order_status: 'preparing', restaurant_id: 'tenant-a' },
        error: null,
      });
      const emptyCodeChain = makeChain({ data: null, error: null });
      const mintedCodeChain = makeChain({
        data: { code_enc: 'enc-minted', closed_at: null },
        error: null,
      });
      const codeChains = [emptyCodeChain, mintedCodeChain];
      mocks.from.mockImplementation((table: string) => {
        if (table === 'orders') return orderChain;
        const next = codeChains.shift();
        if (!next) throw new Error('Unexpected extra order_pickup_codes read');
        return next;
      });

      const res = await readOrderPickupCode(ORDER_ID, 'tenant-a');

      expect(res).toEqual({ success: true, data: { code: '638291' } });
      expect(mocks.mintPickupCode).toHaveBeenCalledTimes(1);
      expect(mocks.mintPickupCode).toHaveBeenCalledWith(ORDER_ID, 'tenant-a');
      expect(mocks.decryptPickupOtp).toHaveBeenCalledWith('enc-minted');
    });

    it('returns the mint error when lazy minting fails', async () => {
      const orderChain = makeChain({
        data: { order_status: 'ready', restaurant_id: 'tenant-a' },
        error: null,
      });
      const emptyCodeChain = makeChain({ data: null, error: null });
      mocks.from.mockImplementation((table: string) =>
        table === 'orders' ? orderChain : emptyCodeChain,
      );
      mocks.mintPickupCode.mockResolvedValueOnce({
        success: false,
        error: 'Could not allocate a unique pickup code',
      });

      const res = await readOrderPickupCode(ORDER_ID, 'tenant-a');

      expect(res).toEqual({
        success: false,
        error: 'Could not allocate a unique pickup code',
      });
    });

    it('logs and returns a generic error when the code read fails at the DB layer', async () => {
      const orderChain = makeChain({
        data: { order_status: 'ready', restaurant_id: 'tenant-a' },
        error: null,
      });
      const codeChain = makeChain({
        data: null,
        error: { message: 'secret relation order_pickup_codes missing' },
      });
      mocks.from.mockImplementation((table: string) =>
        table === 'orders' ? orderChain : codeChain,
      );

      const res = await readOrderPickupCode(ORDER_ID, 'tenant-a');

      expect(res).toEqual({ success: false, error: 'Failed to load pickup code' });
      expect(mocks.loggerError).toHaveBeenCalledTimes(1);
      expect((res.error ?? '').includes('secret')).toBe(false);
    });
  });

  describe('readRiderInfoById', () => {
    it('returns null for an invalid rider UUID without querying', async () => {
      const res = await readRiderInfoById('not-a-uuid');
      expect(res).toBeNull();
      expect(mocks.from).not.toHaveBeenCalled();
    });

    it('reads rider name, phone, and presence by id', async () => {
      const riderChain = makeChain({
        data: { name: 'Vikram', phone: '9123456789', is_online: true },
        error: null,
      });
      mocks.from.mockReturnValue(riderChain);

      const res = await readRiderInfoById(RIDER_ID);

      expect(res).toEqual({ name: 'Vikram', phone: '9123456789', is_online: true });
      expect(mocks.from).toHaveBeenCalledWith('riders');
      expect(riderChain.calls).toEqual([
        ['select', 'name, phone, is_online'],
        ['eq', 'id', RIDER_ID],
        ['single'],
      ]);
    });

    it('normalizes missing optional fields on a found rider', async () => {
      const riderChain = makeChain({
        data: { name: null, phone: '', is_online: null },
        error: null,
      });
      mocks.from.mockReturnValue(riderChain);

      const res = await readRiderInfoById(OTHER_RIDER_ID);

      expect(res).toEqual({ name: '', phone: '', is_online: null });
    });

    it('returns null when the rider is missing or the read errors', async () => {
      mocks.from.mockReturnValueOnce(
        makeChain({ data: null, error: { message: 'not found' } }),
      );
      expect(await readRiderInfoById(RIDER_ID)).toBeNull();

      mocks.from.mockReturnValueOnce(makeChain({ data: null, error: null }));
      expect(await readRiderInfoById(RIDER_ID)).toBeNull();
    });
  });
});
