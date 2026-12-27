import { describe, it, expect, beforeEach, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  tenantDb: vi.fn(),
  getRiderPayoutConfig: vi.fn(),
}));

vi.mock('@/lib/tenantDb', () => ({
  tenantDb: hoisted.tenantDb,
}));

vi.mock('@/lib/riderPayoutConfig', () => ({
  getRiderPayoutConfig: hoisted.getRiderPayoutConfig,
}));

vi.mock('@/lib/weekRange', () => ({
  getCurrentWeekRange: () => ({ weekStart: '2026-12-14', weekEnd: '2026-12-20' }),
  getCurrentMonthRange: () => ({ monthStart: '2026-12-01', monthEnd: '2026-12-31' }),
}));

vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { readRiderEarningsHistory } from '@/lib/riderEarningsRead';

const RIDER_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';

interface QueryResponse {
  data: unknown;
  error: { message: string } | null;
}

interface ChainLog {
  methods: Array<[string, unknown[]]>;
}

function makeTenantDb(responses: Record<string, QueryResponse>): ChainLog {
  const log: ChainLog = { methods: [] };
  const makeChain = (table: string) => {
    const chain: Record<string, unknown> = {
      is: (column: string, value: unknown) => record(table, 'is', [column, value]),
      in: (column: string, values: unknown[]) => record(table, 'in', [column, values]),
      eq: (column: string, value: unknown) => record(table, 'eq', [column, value]),
      gte: (column: string, value: unknown) => record(table, 'gte', [column, value]),
      lte: (column: string, value: unknown) => record(table, 'lte', [column, value]),
      not: (column: string, operator: string, value: unknown) =>
        record(table, 'not', [column, operator, value]),
      order: (column: string, options: unknown) => record(table, 'order', [column, options]),
      maybeSingle: () => {
        log.methods.push(['maybeSingle', [table]]);
        return Promise.resolve(responses[table] ?? { data: null, error: null });
      },
      then: (
        resolve: (value: QueryResponse) => unknown,
        reject: (reason: unknown) => unknown,
      ) => Promise.resolve(responses[table] ?? { data: [], error: null }).then(resolve, reject),
    };
    const record = (t: string, name: string, args: unknown[]) => {
      log.methods.push(['query', t, name, args]);
      return chain;
    };
    return chain;
  };
  hoisted.tenantDb.mockImplementation((tenantId: string) => {
    log.methods.push(['tenantDb', tenantId]);
    return {
      select: (table: string) => {
        log.methods.push(['select', table]);
        return makeChain(table);
      },
    };
  });
  return log;
}

describe('readRiderEarningsHistory tenant scoping', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hoisted.getRiderPayoutConfig.mockResolvedValue({
      perKmRate: 12,
    });
  });

  it('returns an empty tenant-scoped history without touching the database when tenantId is null', async () => {
    const result = await readRiderEarningsHistory(RIDER_ID, null);

    expect(hoisted.tenantDb).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.penalties).toEqual([]);
      expect(result.data.recentOrders).toEqual([]);
      expect(result.data.settlement).toBeNull();
      expect(result.data.weekDays).toHaveLength(7);
      expect(result.data.weekDays.every((day) => day.netTotal === 0)).toBe(true);
      expect(result.data.monthWeeks.every((week) => week.netTotal === 0)).toBe(true);
    }
  });

  it('reads every query through tenantDb(tenantId) and includes cancelled leg pay in earnings', async () => {
    const log = makeTenantDb({
      orders: { data: [], error: null },
      order_returns: { data: [], error: null },
      rider_settlements: { data: null, error: null },
    });
    // First orders query (delivered) and second orders query (cancelled) share
    // the table key; return cancelled pay on both via a chain-aware override.
    hoisted.tenantDb.mockImplementation((tenantId: string) => {
      let ordersCall = 0;
      return {
        select: (table: string) => {
          log.methods.push(['select', table]);
          if (table === 'orders') {
            ordersCall += 1;
            if (ordersCall === 1) {
              log.methods.push(['orders-delivered', tenantId]);
              return {
                is: () => ({
                  eq: () => ({
                    eq: () => ({
                      gte: () => ({ order: () => Promise.resolve({ data: [], error: null }) }),
                    }),
                  }),
                }),
              };
            }
            log.methods.push(['orders-cancelled', tenantId]);
            return {
              is: () => ({
                eq: () => ({
                  eq: () => ({
                    not: () => ({
                      gte: () => ({
                        lte: () =>
                          Promise.resolve({
                            data: [
                              {
                                id: 'cancel-1',
                                rider_earning: 30,
                                updated_at: '2026-12-15T06:00:00.000Z',
                                cancellation_stage: 3,
                                utf_at: null,
                              },
                            ],
                            error: null,
                          }),
                      }),
                    }),
                  }),
                }),
              }),
            };
          }
          if (table === 'order_returns') {
            return {
              eq: () => ({
                in: () => ({
                  gte: () => ({ order: () => Promise.resolve({ data: [], error: null }) }),
                }),
              }),
            };
          }
          return {
            eq: () => ({
              eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }),
            }),
          };
        },
      };
    });

    const result = await readRiderEarningsHistory(RIDER_ID, 'tenant-a');

    expect(hoisted.tenantDb).toHaveBeenCalledWith('tenant-a');
    expect(hoisted.getRiderPayoutConfig).toHaveBeenCalledWith('tenant-a');
    expect(result.success).toBe(true);
    if (result.success) {
      const totalCancelled = result.data.weekDays.reduce(
        (sum, day) => sum + day.cancelledEarnings,
        0,
      );
      expect(totalCancelled).toBe(30);
      expect(result.data.weekDays.every((day) => day.otherEarnings === 0)).toBe(true);
    }
  });

  it('returns a generic failure when a tenant-scoped query reports an error', async () => {
    makeTenantDb({
      orders: { data: null, error: { message: 'permission denied' } },
      order_returns: { data: null, error: { message: 'permission denied' } },
      rider_settlements: { data: null, error: { message: 'permission denied' } },
    });

    const result = await readRiderEarningsHistory(RIDER_ID, 'tenant-a');

    expect(result).toEqual({ success: false, error: 'Could not load earnings' });
  });

  it('threads order.created_at as placedAt on legacy null-earning recentOrders fallback', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T17:30:00.000Z')); // 23:00 IST (outside peak)
    try {
      hoisted.getRiderPayoutConfig.mockResolvedValueOnce({
        perKmRate: 12,
        returnPayEnabled: false,
        returnPayPerKm: 3,
        peakPayEnabled: true,
        peakPayStart: '19:00',
        peakPayEnd: '22:00',
        peakPayAmount: 25,
      });

      hoisted.tenantDb.mockImplementation(() => {
        let ordersCall = 0;
        return {
          select: (table: string) => {
            if (table === 'orders') {
              ordersCall += 1;
              if (ordersCall === 1) {
                return {
                  is: () => ({
                    eq: () => ({
                      eq: () => ({
                        gte: () => ({
                          order: () =>
                            Promise.resolve({
                              data: [
                                {
                                  id: 'o-legacy',
                                  friendly_id: 'ORD-1',
                                  rider_earning: null,
                                  distance_km: 3,
                                  delivered_at: '2026-12-15T15:00:00.000Z',
                                  created_at: '2026-12-15T14:30:00.000Z', // 20:00 IST (inside peak)
                                },
                              ],
                              error: null,
                            }),
                        }),
                      }),
                    }),
                  }),
                };
              }
              return {
                is: () => ({
                  eq: () => ({
                    eq: () => ({
                      not: () => ({
                        gte: () => ({
                          lte: () => Promise.resolve({ data: [], error: null }),
                        }),
                      }),
                    }),
                  }),
                }),
              };
            }
            if (table === 'order_returns') {
              return {
                eq: () => ({
                  in: () => ({
                    gte: () => ({ order: () => Promise.resolve({ data: [], error: null }) }),
                  }),
                }),
              };
            }
            return {
              eq: () => ({
                eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }),
              }),
            };
          },
        };
      });

      const result = await readRiderEarningsHistory(RIDER_ID, 'tenant-a');
      expect(result.success).toBe(true);
      if (result.success) {
        // 3 * 12 = 36 + 25 peak = 61
        expect(result.data.recentOrders[0]?.amount).toBe(61);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
