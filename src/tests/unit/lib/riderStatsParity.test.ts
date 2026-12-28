import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const db = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { from: db.from, rpc: vi.fn() },
}));

vi.mock('@/lib/logger', () => ({
  logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { readRiderDashboardData } from '@/lib/riderDashboardRead';
import { readRiderEarningsHistory } from '@/lib/riderEarningsRead';

const RIDER_ID = '00000000-0000-0000-0000-000000000001';
const TENANT_ID = '11111111-1111-4111-8111-111111111111';

interface Probe {
  table: string;
  eqs: Record<string, unknown>;
  gtes: Record<string, string>;
  ltes: Record<string, string>;
  lts: Record<string, string>;
}

function applyWindow(rows: Array<Record<string, unknown>>, probe: Probe) {
  return rows.filter((row) => {
    for (const [col, bound] of Object.entries(probe.gtes)) {
      const val = row[col];
      if (typeof val !== 'string' || Date.parse(val) < Date.parse(bound)) return false;
    }
    for (const [col, bound] of Object.entries(probe.ltes)) {
      const val = row[col];
      if (typeof val !== 'string' || Date.parse(val) > Date.parse(bound)) return false;
    }
    for (const [col, bound] of Object.entries(probe.lts)) {
      const val = row[col];
      if (typeof val !== 'string' || Date.parse(val) >= Date.parse(bound)) return false;
    }
    return true;
  });
}

const deliveredRows = [
  { id: 'd1', friendly_id: 'ORD-1', rider_earning: 60, distance_km: 4.5, delivered_at: '2026-12-16T10:00:00+05:30' },
  { id: 'd2', friendly_id: 'ORD-2', rider_earning: 40, distance_km: 2.0, delivered_at: '2026-12-15T18:00:00+05:30' },
];

const cancelledRows = [
  { id: 'c1', friendly_id: 'ORD-51', rider_earning: 48, cancellation_stage: 3, utf_at: null, updated_at: '2026-12-16T11:00:00+05:30' },
  { id: 'c2', friendly_id: 'ORD-52', rider_earning: 0, cancellation_stage: 3, utf_at: null, updated_at: '2026-12-16T12:00:00+05:30' },
  {
    id: 'c3',
    friendly_id: 'ORD-53',
    rider_earning: 35,
    cancellation_stage: 2,
    utf_at: '2026-12-15T19:00:00+05:30',
    updated_at: '2026-12-15T19:00:00+05:30',
  },
  { id: 'c4', friendly_id: 'ORD-54', rider_earning: 55, cancellation_stage: 2, utf_at: null, updated_at: '2026-12-16T09:00:00+05:30' },
];

function installScenarioDb() {
  const probes: Probe[] = [];
  db.from.mockReset();
  db.from.mockImplementation((table: string) => {
    const probe: Probe = { table, eqs: {}, gtes: {}, ltes: {}, lts: {} };
    probes.push(probe);

    const resolveData = () => {
      if (table === 'riders') {
        return {
          data: {
            total_deliveries: 10,
            total_earnings: 5000,
            rider_memberships: [{ id: 'm1', restaurant_id: TENANT_ID, status: 'active' }],
          },
          error: null,
        };
      }
      if (table === 'orders') {
        if (probe.eqs.order_status === 'delivered') {
          return { data: applyWindow(deliveredRows, probe), error: null };
        }
        if (probe.eqs.order_status === 'cancelled') {
          return { data: applyWindow(cancelledRows, probe), error: null };
        }
        return { data: [], error: null };
      }
      if (table === 'rider_settlements' || table === 'restaurant_settings_v2' || table === 'app_settings') {
        return { data: null, error: null };
      }
      return { data: [], error: null };
    };

    const chain: Record<string, unknown> = {};
    const proxy: unknown = new Proxy(chain, {
      get: (_t, prop) => {
        if (prop === 'then' || prop === 'catch') {
          const p = Promise.resolve(resolveData());
          return p[prop].bind(p);
        }
        if (prop === 'eq') {
          return (col: string, val: unknown) => {
            probe.eqs[col] = val;
            return proxy;
          };
        }
        if (prop === 'gte') {
          return (col: string, val: string) => {
            probe.gtes[col] = val;
            return proxy;
          };
        }
        if (prop === 'lte') {
          return (col: string, val: string) => {
            probe.ltes[col] = val;
            return proxy;
          };
        }
        if (prop === 'lt') {
          return (col: string, val: string) => {
            probe.lts[col] = val;
            return proxy;
          };
        }
        return () => proxy;
      },
    });
    return proxy;
  });
  return probes;
}

describe('terminal stats earnings parity with earnings history (#155)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Wednesday 2026-12-16 14:00 IST
    vi.setSystemTime(new Date('2026-12-16T14:00:00+05:30'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('matches gross today and week delivered + payable-cancelled totals from earnings history', async () => {
    const probes = installScenarioDb();

    const [dashboard, earnings] = await Promise.all([
      readRiderDashboardData(RIDER_ID),
      readRiderEarningsHistory(RIDER_ID, TENANT_ID),
    ]);

    expect(dashboard.success).toBe(true);
    expect(earnings.success).toBe(true);
    if (!earnings.success) return;

    const todayBucket = earnings.data.weekDays.find((d) => d.date === '2026-12-16');
    const earningsTodayGross =
      (todayBucket?.deliveredEarnings ?? 0) +
      (todayBucket?.cancelledEarnings ?? 0) +
      (todayBucket?.otherEarnings ?? 0);
    const earningsWeekGross = earnings.data.weekDays.reduce(
      (sum, d) => sum + d.deliveredEarnings + d.cancelledEarnings + d.otherEarnings,
      0,
    );

    expect(dashboard.stats?.todayEarnings).toBe(earningsTodayGross);
    expect(dashboard.stats?.weekEarnings).toBe(earningsWeekGross);
    expect(dashboard.stats?.todayEarnings).toBe(60 + 48);
    expect(dashboard.stats?.weekEarnings).toBe(60 + 40 + 48 + 35);
    expect(dashboard.stats?.todayDeliveries).toBe(1);
    expect(dashboard.stats?.weekDeliveries).toBe(2);

    const statsDelivered = probes.find(
      (p) => p.table === 'orders' && p.eqs.order_status === 'delivered' && p.lts.delivered_at,
    );
    expect(statsDelivered?.eqs.restaurant_id).toBe(TENANT_ID);
  });

  it('does not expose payoutConfig or peak/return settings on dashboard payload and resolves null active-order earning server-side', async () => {
    const activeOrders = [
      {
        id: 'act-1',
        friendly_id: 'ORD-99',
        order_status: 'out_for_delivery',
        customer_name: 'Asha',
        customer_phone: '9999999999',
        delivery_address: '10 MG Rd',
        distance_km: 3.4,
        rider_earning: null,
        lat: 12.97,
        lng: 77.59,
        manual_dispatch: false,
        batch_id: null,
        batch_index: null,
        rider_accepted_at: '2026-12-16T08:15:00.000Z',
        rider_id: RIDER_ID,
        delivery_code_required: false,
        payment_method: 'cod',
        // 13:30 UTC == 19:00 IST (inside 18:00-22:00 peak window)
        created_at: '2026-12-16T13:30:00.000Z',
      },
    ];
    const settingsRow = {
      leave_at_door_enabled: false,
      rider_base_rate_per_km: 15,
      return_pay_enabled: true,
      return_pay_per_km: 4,
      peak_pay_enabled: true,
      peak_pay_start: '18:00',
      peak_pay_end: '22:00',
      peak_pay_amount: 25,
    };

    db.from.mockReset();
    db.from.mockImplementation((table: string) => {
      const probe: Probe = { table, eqs: {}, gtes: {}, ltes: {}, lts: {} };
      let notCall = false;
      const resolveData = () => {
        if (table === 'riders') {
          return {
            data: {
              total_deliveries: 10,
              total_earnings: 5000,
              rider_memberships: [{ id: 'm1', restaurant_id: TENANT_ID, status: 'active' }],
            },
            error: null,
          };
        }
        if (table === 'orders') {
          if (notCall) return { data: activeOrders, error: null };
          return { data: [], error: null };
        }
        if (table === 'restaurant_settings_v2') {
          return { data: settingsRow, error: null };
        }
        return { data: [], error: null };
      };
      const chain: Record<string, unknown> = {};
      const proxy: unknown = new Proxy(chain, {
        get: (_t, prop) => {
          if (prop === 'then' || prop === 'catch') {
            const p = Promise.resolve(resolveData());
            return p[prop].bind(p);
          }
          if (prop === 'eq') {
            return (col: string, val: unknown) => {
              probe.eqs[col] = val;
              return proxy;
            };
          }
          if (prop === 'not') {
            return (col: string) => {
              if (col === 'order_status') notCall = true;
              return proxy;
            };
          }
          return () => proxy;
        },
      });
      return proxy;
    });

    const dashboard = await readRiderDashboardData(RIDER_ID);

    expect(dashboard.success).toBe(true);
    expect('payoutConfig' in dashboard).toBe(false);
    const serialized = JSON.stringify(dashboard);
    for (const secretKey of ['payoutConfig', 'peakPayStart', 'peakPayEnd', 'peakPayAmount', 'returnPayPerKm']) {
      expect(serialized).not.toContain(secretKey);
    }
    // 4 km started * 15 = 60 base + round(3.4 * 4) = 14 return + 25 peak = 99
    expect(dashboard.activeOrders).toHaveLength(1);
    expect(dashboard.activeOrders?.[0]?.rider_earning).toBe(99);
  });
});
