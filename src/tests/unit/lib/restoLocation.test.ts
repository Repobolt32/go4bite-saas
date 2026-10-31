import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({ supabaseAdmin: { from: db.from } }));
vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

import { getRestoCoordinatesFromDb } from '@/lib/restoLocation';

function mockResult(result: { data: unknown; error: unknown }) {
  db.from.mockReturnValue({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => result,
      }),
    }),
  });
}

beforeEach(() => {
  db.from.mockReset();
  process.env.NEXT_PUBLIC_RESTO_LAT = '12.9';
  process.env.NEXT_PUBLIC_RESTO_LNG = '77.5';
});

afterEach(() => {
  delete process.env.NEXT_PUBLIC_RESTO_LAT;
  delete process.env.NEXT_PUBLIC_RESTO_LNG;
  vi.restoreAllMocks();
});

describe('getRestoCoordinatesFromDb', () => {
  it('returns valid coordinates from app_settings', async () => {
    mockResult({ data: { resto_lat: 19.07, resto_lng: 72.87 }, error: null });
    await expect(getRestoCoordinatesFromDb()).resolves.toEqual({ lat: 19.07, lng: 72.87 });
    expect(db.from).toHaveBeenCalledWith('app_settings');
  });

  it('falls back to env when the stored coordinates are 0,0', async () => {
    mockResult({ data: { resto_lat: 0, resto_lng: 0 }, error: null });
    await expect(getRestoCoordinatesFromDb()).resolves.toEqual({ lat: 12.9, lng: 77.5 });
  });

  it('falls back to env when the db read errors', async () => {
    mockResult({ data: null, error: { message: 'boom' } });
    await expect(getRestoCoordinatesFromDb()).resolves.toEqual({ lat: 12.9, lng: 77.5 });
  });

  it('throws when the db fails and env coordinates are missing', async () => {
    delete process.env.NEXT_PUBLIC_RESTO_LAT;
    mockResult({ data: null, error: { message: 'boom' } });
    await expect(getRestoCoordinatesFromDb()).rejects.toThrow(/NEXT_PUBLIC_RESTO_LAT/);
  });
});
