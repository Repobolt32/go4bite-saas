import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { Client } from 'pg';
import { startEmbeddedPostgres, replayAllMigrations, type EmbeddedPgHandle } from './support/embeddedPg';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const PENALTY_MIGRATION = '20270101000700_penalty_carry_forward.sql';

function replayMod() {
  const require = createRequire(import.meta.url);
  return require('../../../../scripts/replay-migrations.js') as {
    replay: (args: { dir: string; client: Client }) => Promise<{ applied: number; total: number }>;
  };
}

let riderSeq = 0;

async function createRestaurant(client: Client, name = 'Test Restaurant'): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    'INSERT INTO public.restaurants (name) VALUES ($1) RETURNING id',
    [name],
  );
  return rows[0].id;
}

async function createRider(client: Client, label = 'rider'): Promise<string> {
  riderSeq += 1;
  const suffix = `${riderSeq}${Math.floor(Math.random() * 1_000_000)}`.slice(0, 10);
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO public.riders (username, phone, password_hash, name)
     VALUES ($1, $2, 'hash', $3) RETURNING id`,
    [`${label}-${suffix}`, `9${riderSeq}${String(Date.now()).slice(-7)}`, `Rider ${suffix}`],
  );
  return rows[0].id;
}

async function createPenaltyReturn(
  client: Client,
  args: {
    restaurantId: string;
    riderId: string;
    penalty: number;
    confirmedAt?: string;
    status?: 'returned' | 'force_closed';
  },
): Promise<{ returnId: string; orderId: string }> {
  const orderId = randomUUID();
  await client.query(
    `INSERT INTO public.orders
       (id, customer_name, customer_phone, delivery_address, items, total_amount,
        payment_method, order_status, restaurant_id, rider_id)
     VALUES ($1, 'Test Customer', '9000000000', 'Test Address', '[]'::jsonb, 100,
             'cod', 'cancelled', $2, $3)`,
    [orderId, args.restaurantId, args.riderId],
  );
  const { rows } = await client.query<{ id: string }>(
    `INSERT INTO public.order_returns
       (order_id, rider_id, restaurant_id, status, penalty_amount, confirmed_at)
     VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now()))
     RETURNING id`,
    [
      orderId,
      args.riderId,
      args.restaurantId,
      args.status ?? 'returned',
      args.penalty,
      args.confirmedAt ?? null,
    ],
  );
  return { returnId: rows[0].id, orderId };
}

async function settle(
  client: Client,
  args: {
    restaurantId: string;
    riderId: string;
    weekStart: string;
    weekEnd: string;
    deliveries?: number;
    earnings: number;
    bonus?: number;
    notes?: string | null;
    basePay?: number;
    returnPay?: number;
    peakPay?: number;
  },
): Promise<number> {
  const { rows } = await client.query<{ delta: string }>(
    `SELECT public.settle_rider_week(
       $1::uuid, $2::uuid, $3::date, $4::date,
       $5::integer, $6::numeric, $7::numeric, 0::numeric, $8::text,
       $9::numeric, $10::numeric, $11::numeric
     ) AS delta`,
    [
      args.restaurantId,
      args.riderId,
      args.weekStart,
      args.weekEnd,
      args.deliveries ?? 0,
      args.earnings,
      args.bonus ?? 0,
      args.notes ?? null,
      args.basePay ?? args.earnings,
      args.returnPay ?? 0,
      args.peakPay ?? 0,
    ],
  );
  return Number(rows[0].delta);
}

async function fetchSettlement(
  client: Client,
  restaurantId: string,
  riderId: string,
  weekStart: string,
) {
  const { rows } = await client.query<{
    id: string;
    total_earnings: string;
    total_amount: string;
    delivered_base_pay: string | null;
    delivered_return_pay: string | null;
    delivered_peak_pay: string | null;
  }>(
    `SELECT id, total_earnings, total_amount, delivered_base_pay,
            delivered_return_pay, delivered_peak_pay
       FROM public.rider_settlements
      WHERE restaurant_id = $1 AND rider_id = $2 AND week_start = $3::date`,
    [restaurantId, riderId, weekStart],
  );
  return rows[0];
}

async function fetchDebt(
  client: Client,
  restaurantId: string,
  riderId: string,
): Promise<number> {
  const { rows } = await client.query<{ outstanding_penalty_debt: string }>(
    `SELECT outstanding_penalty_debt FROM public.rider_debt_balances
      WHERE restaurant_id = $1 AND rider_id = $2`,
    [restaurantId, riderId],
  );
  return rows[0] ? Number(rows[0].outstanding_penalty_debt) : 0;
}

async function fetchReturnMarker(client: Client, returnId: string) {
  const { rows } = await client.query<{
    penalty_applied_at: string | null;
    penalty_applied_settlement_id: string | null;
  }>(
    `SELECT penalty_applied_at, penalty_applied_settlement_id
       FROM public.order_returns WHERE id = $1`,
    [returnId],
  );
  return rows[0];
}

async function fetchRiderTotalSettled(client: Client, riderId: string): Promise<number> {
  const { rows } = await client.query<{ total_settled: string }>(
    'SELECT total_settled FROM public.riders WHERE id = $1',
    [riderId],
  );
  return Number(rows[0].total_settled);
}

describe('Penalty carry-forward — tenant-keyed debt and applied markers', () => {
  let pg: EmbeddedPgHandle;
  let client: Client;

  beforeAll(async () => {
    pg = await startEmbeddedPostgres({ prefix: 'penalty-cf-', portBase: 57600 });
    client = pg.client;
    const { applied, total } = await replayAllMigrations(client);
    expect(applied).toBe(total);
  }, 300000);

  afterAll(async () => {
    await pg?.stop();
  });

  it('floors a low-earnings penalized week at zero cash and carries the shortfall as debt', async () => {
    const restaurantId = await createRestaurant(client, 'Penalty Low Earnings');
    const riderId = await createRider(client, 'low');
    const { returnId } = await createPenaltyReturn(client, {
      restaurantId,
      riderId,
      penalty: 410,
      confirmedAt: '2026-06-10T10:00:00Z',
    });

    // ₹216 earned against ₹410 penalty => net -₹194: cash 0, debt ₹194.
    const delta = await settle(client, {
      restaurantId,
      riderId,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
      deliveries: 2,
      earnings: 216,
      basePay: 216,
    });

    expect(delta).toBe(0);
    const settlement = await fetchSettlement(client, restaurantId, riderId, '2026-06-15');
    expect(Number(settlement.total_earnings)).toBe(216);
    expect(Number(settlement.total_amount)).toBe(0);
    expect(Number(settlement.delivered_base_pay)).toBe(216);
    expect(await fetchDebt(client, restaurantId, riderId)).toBe(194);
    const marker = await fetchReturnMarker(client, returnId);
    expect(marker.penalty_applied_at).not.toBeNull();
    expect(marker.penalty_applied_settlement_id).toBe(settlement.id);
    expect(await fetchRiderTotalSettled(client, riderId)).toBe(0);
  });

  it('absorbs carried debt from the next settlement before paying cash', async () => {
    const restaurantId = await createRestaurant(client, 'Penalty Absorb');
    const riderId = await createRider(client, 'absorb');
    await createPenaltyReturn(client, {
      restaurantId,
      riderId,
      penalty: 410,
      confirmedAt: '2026-06-10T10:00:00Z',
    });

    await settle(client, {
      restaurantId,
      riderId,
      weekStart: '2026-06-15',
      weekEnd: '2026-06-21',
      earnings: 216,
    });
    expect(await fetchDebt(client, restaurantId, riderId)).toBe(194);

    // Next week ₹300 earned, no new penalties => cash 106, debt cleared.
    const delta = await settle(client, {
      restaurantId,
      riderId,
      weekStart: '2026-06-22',
      weekEnd: '2026-06-28',
      deliveries: 1,
      earnings: 300,
      basePay: 300,
    });

    expect(delta).toBe(106);
    const settlement = await fetchSettlement(client, restaurantId, riderId, '2026-06-22');
    expect(Number(settlement.total_earnings)).toBe(300);
    expect(Number(settlement.total_amount)).toBe(106);
    expect(await fetchDebt(client, restaurantId, riderId)).toBe(0);
    expect(await fetchRiderTotalSettled(client, riderId)).toBe(106);
  });

  it('settles a penalty-only week with zero deliveries as ₹0 cash plus debt', async () => {
    const restaurantId = await createRestaurant(client, 'Penalty Only');
    const riderId = await createRider(client, 'only');
    const { returnId } = await createPenaltyReturn(client, {
      restaurantId,
      riderId,
      penalty: 100,
      status: 'force_closed',
    });

    const delta = await settle(client, {
      restaurantId,
      riderId,
      weekStart: '2026-07-06',
      weekEnd: '2026-07-12',
      deliveries: 0,
      earnings: 0,
    });

    expect(delta).toBe(0);
    const settlement = await fetchSettlement(client, restaurantId, riderId, '2026-07-06');
    expect(Number(settlement.total_earnings)).toBe(0);
    expect(Number(settlement.total_amount)).toBe(0);
    expect(await fetchDebt(client, restaurantId, riderId)).toBe(100);
    expect((await fetchReturnMarker(client, returnId)).penalty_applied_settlement_id).toBe(
      settlement.id,
    );
  });

  it('applies every unapplied penalty regardless of the week it was confirmed, at most once', async () => {
    const restaurantId = await createRestaurant(client, 'Penalty All Weeks');
    const riderId = await createRider(client, 'allweeks');
    const oldPenalty = await createPenaltyReturn(client, {
      restaurantId,
      riderId,
      penalty: 30,
      confirmedAt: '2025-01-02T10:00:00Z',
    });
    const recentPenalty = await createPenaltyReturn(client, {
      restaurantId,
      riderId,
      penalty: 20,
      confirmedAt: '2030-01-01T10:00:00Z',
    });

    // Week with ₹100 earnings absorbs both old and future-dated penalties once.
    await settle(client, {
      restaurantId,
      riderId,
      weekStart: '2026-07-13',
      weekEnd: '2026-07-19',
      deliveries: 1,
      earnings: 100,
    });

    const s1 = await fetchSettlement(client, restaurantId, riderId, '2026-07-13');
    expect(Number(s1.total_amount)).toBe(50);
    expect(await fetchDebt(client, restaurantId, riderId)).toBe(0);
    expect((await fetchReturnMarker(client, oldPenalty.returnId)).penalty_applied_settlement_id).toBe(
      s1.id,
    );
    expect(
      (await fetchReturnMarker(client, recentPenalty.returnId)).penalty_applied_settlement_id,
    ).toBe(s1.id);

    // Re-settling the same week converges: no double deduction.
    const retryDelta = await settle(client, {
      restaurantId,
      riderId,
      weekStart: '2026-07-13',
      weekEnd: '2026-07-19',
      deliveries: 1,
      earnings: 100,
    });
    expect(retryDelta).toBe(0);
    const s1Again = await fetchSettlement(client, restaurantId, riderId, '2026-07-13');
    expect(s1Again.id).toBe(s1.id);
    expect(Number(s1Again.total_amount)).toBe(50);
    expect(await fetchDebt(client, restaurantId, riderId)).toBe(0);
    expect(await fetchRiderTotalSettled(client, riderId)).toBe(50);

    // Next week has no new penalties: full earnings are paid.
    const nextDelta = await settle(client, {
      restaurantId,
      riderId,
      weekStart: '2026-07-20',
      weekEnd: '2026-07-26',
      deliveries: 1,
      earnings: 100,
    });
    expect(nextDelta).toBe(100);
    const s2 = await fetchSettlement(client, restaurantId, riderId, '2026-07-20');
    expect(Number(s2.total_amount)).toBe(100);
    expect(await fetchDebt(client, restaurantId, riderId)).toBe(0);
  });

  it('keeps debt independent per (restaurant_id, rider_id) for the same rider', async () => {
    const tenantA = await createRestaurant(client, 'Tenant A');
    const tenantB = await createRestaurant(client, 'Tenant B');
    const riderId = await createRider(client, 'shared');
    const penaltyA = await createPenaltyReturn(client, {
      restaurantId: tenantA,
      riderId,
      penalty: 150,
    });
    const penaltyB = await createPenaltyReturn(client, {
      restaurantId: tenantB,
      riderId,
      penalty: 30,
    });

    // Tenant A fails to absorb its ₹150 penalty => A debt ₹150, B untouched.
    await settle(client, {
      restaurantId: tenantA,
      riderId,
      weekStart: '2026-08-03',
      weekEnd: '2026-08-09',
      earnings: 0,
    });
    expect(await fetchDebt(client, tenantA, riderId)).toBe(150);
    expect(await fetchDebt(client, tenantB, riderId)).toBe(0);
    expect(
      (await fetchReturnMarker(client, penaltyA.returnId)).penalty_applied_settlement_id,
    ).not.toBeNull();
    // Tenant B's penalty is untouched by tenant A's settlement.
    expect((await fetchReturnMarker(client, penaltyB.returnId)).penalty_applied_at).toBeNull();

    // Tenant B settles ₹100 earnings with its own ₹30 penalty => pays ₹70, no A debt absorbed.
    const deltaB = await settle(client, {
      restaurantId: tenantB,
      riderId,
      weekStart: '2026-08-03',
      weekEnd: '2026-08-09',
      deliveries: 1,
      earnings: 100,
    });
    expect(deltaB).toBe(70);
    expect(await fetchDebt(client, tenantB, riderId)).toBe(0);
    expect(await fetchDebt(client, tenantA, riderId)).toBe(150);
    const sB = await fetchSettlement(client, tenantB, riderId, '2026-08-03');
    expect(Number(sB.total_amount)).toBe(70);
    expect(
      (await fetchReturnMarker(client, penaltyB.returnId)).penalty_applied_settlement_id,
    ).toBe(sB.id);
  });

  it('serializes concurrent settlements for the same tenant+rider so a penalty applies once', async () => {
    const restaurantId = await createRestaurant(client, 'Concurrent');
    const riderId = await createRider(client, 'concat');
    const penalty = await createPenaltyReturn(client, {
      restaurantId,
      riderId,
      penalty: 100,
    });

    const { Client: PgClient } = await import('pg');
    const clients = await Promise.all(
      Array.from({ length: 2 }, async () => {
        const c = new PgClient({
          host: '127.0.0.1',
          port: pg.port,
          user: 'postgres',
          password: 'postgres',
          database: 'postgres',
        });
        await c.connect();
        return c;
      }),
    );

    try {
      await Promise.all([
        settle(clients[0], {
          restaurantId,
          riderId,
          weekStart: '2026-09-07',
          weekEnd: '2026-09-13',
          earnings: 0,
        }),
        settle(clients[1], {
          restaurantId,
          riderId,
          weekStart: '2026-09-14',
          weekEnd: '2026-09-20',
          deliveries: 1,
          earnings: 150,
        }),
      ]);
    } finally {
      await Promise.all(clients.map((c) => c.end().catch(() => {})));
    }

    const { rows: settlements } = await client.query<{ total_amount: string }>(
      `SELECT total_amount FROM public.rider_settlements
        WHERE restaurant_id = $1 AND rider_id = $2`,
      [restaurantId, riderId],
    );
    const totalPaid = settlements.reduce((sum, row) => sum + Number(row.total_amount), 0);
    expect(settlements).toHaveLength(2);
    expect(totalPaid).toBe(50);
    expect(await fetchDebt(client, restaurantId, riderId)).toBe(0);
    expect(await fetchRiderTotalSettled(client, riderId)).toBe(50);
    const marker = await fetchReturnMarker(client, penalty.returnId);
    expect(marker.penalty_applied_at).not.toBeNull();
    expect(marker.penalty_applied_settlement_id).not.toBeNull();
  });

  it('enforces ownership, RLS, and service-role-only privileges on rider_debt_balances', async () => {
    const rls = await client.query<{ relrowsecurity: boolean }>(
      `SELECT relrowsecurity FROM pg_class WHERE oid = 'public.rider_debt_balances'::regclass`,
    );
    expect(rls.rows[0].relrowsecurity).toBe(true);
    const privileges = await client.query<{
      anon_select: boolean;
      auth_select: boolean;
      service_select: boolean;
    }>(
      `SELECT
         has_table_privilege('anon', 'public.rider_debt_balances', 'SELECT') AS anon_select,
         has_table_privilege('authenticated', 'public.rider_debt_balances', 'SELECT') AS auth_select,
         has_table_privilege('service_role', 'public.rider_debt_balances', 'SELECT') AS service_select`,
    );
    expect(privileges.rows[0]).toEqual({
      anon_select: false,
      auth_select: false,
      service_select: true,
    });

    const fn = await client.query<{ anon_exec: boolean; auth_exec: boolean; service_exec: boolean }>(
      `SELECT
         has_function_privilege('anon', 'public.settle_rider_week(uuid,uuid,date,date,integer,numeric,numeric,numeric,text,numeric,numeric,numeric)', 'EXECUTE') AS anon_exec,
         has_function_privilege('authenticated', 'public.settle_rider_week(uuid,uuid,date,date,integer,numeric,numeric,numeric,text,numeric,numeric,numeric)', 'EXECUTE') AS auth_exec,
         has_function_privilege('service_role', 'public.settle_rider_week(uuid,uuid,date,date,integer,numeric,numeric,numeric,text,numeric,numeric,numeric)', 'EXECUTE') AS service_exec`,
    );
    expect(fn.rows[0]).toEqual({ anon_exec: false, auth_exec: false, service_exec: true });

    // The tenant debt table rejects negative debt.
    const restaurantId = await createRestaurant(client, 'Check Constraint');
    const riderId = await createRider(client, 'check');
    await expect(
      client.query(
        `INSERT INTO public.rider_debt_balances
           (restaurant_id, rider_id, outstanding_penalty_debt)
         VALUES ($1, $2, -1)`,
        [restaurantId, riderId],
      ),
    ).rejects.toThrow(/check constraint|violates/i);

    // Settlement cash-paid and gross columns reject negative new values.
    await expect(
      client.query(
        `INSERT INTO public.rider_settlements
           (restaurant_id, rider_id, week_start, week_end, total_deliveries,
            total_earnings, total_bonus, total_amount)
         VALUES ($1, $2, '2026-10-05', '2026-10-11', 0, 100, 0, -1)`,
        [restaurantId, riderId],
      ),
    ).rejects.toThrow(/check constraint|violates/i);
  });
});

describe('Penalty carry-forward — legacy snapshots stay readable', () => {
  let pg: EmbeddedPgHandle | undefined;
  let tmpDir: string | undefined;

  beforeAll(async () => {
    pg = await startEmbeddedPostgres({ prefix: 'penalty-cf-legacy-', portBase: 58000 });
    tmpDir = mkdtempSync(join(os.tmpdir(), 'penalty-cf-prev-'));
    const subDir = join(tmpDir, 'migrations');
    mkdirSync(subDir);
    for (const file of readdirSync(MIGRATIONS_DIR)) {
      if (!file.endsWith('.sql') || file === PENALTY_MIGRATION) continue;
      copyFileSync(join(MIGRATIONS_DIR, file), join(subDir, file));
    }
    const result = await replayMod().replay({ dir: subDir, client: pg.client });
    expect(result.applied).toBe(result.total);
  }, 300000);

  afterAll(async () => {
    await pg?.stop();
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  it('keeps pre-existing negative/legacy breakdown rows readable after the migration', async () => {
    const client = pg!.client;
    const restaurantId = await createRestaurant(client, 'Legacy Snapshot');
    const riderId = await createRider(client, 'legacy');

    // Pre-migration row: negative net stored as cash, NULL component snapshots.
    await client.query(
      `INSERT INTO public.rider_settlements
         (restaurant_id, rider_id, week_start, week_end, total_deliveries,
          total_earnings, total_bonus, total_amount)
       VALUES ($1, $2, '2026-05-04', '2026-05-10', 1, 216, 0, -194)`,
      [restaurantId, riderId],
    );

    const singleDir = join(tmpDir!, 'penalty');
    mkdirSync(singleDir, { recursive: true });
    copyFileSync(join(MIGRATIONS_DIR, PENALTY_MIGRATION), join(singleDir, PENALTY_MIGRATION));
    const applied = await replayMod().replay({ dir: singleDir, client });
    expect(applied.applied).toBe(1);

    const { rows } = await client.query<{
      total_earnings: string;
      total_amount: string;
      delivered_base_pay: string | null;
      delivered_return_pay: string | null;
      delivered_peak_pay: string | null;
    }>(
      `SELECT total_earnings, total_amount, delivered_base_pay,
              delivered_return_pay, delivered_peak_pay
         FROM public.rider_settlements
        WHERE restaurant_id = $1 AND rider_id = $2`,
      [restaurantId, riderId],
    );
    expect(Number(rows[0].total_earnings)).toBe(216);
    expect(Number(rows[0].total_amount)).toBe(-194);
    expect(rows[0].delivered_base_pay).toBeNull();
    expect(rows[0].delivered_return_pay).toBeNull();
    expect(rows[0].delivered_peak_pay).toBeNull();
  });
});
