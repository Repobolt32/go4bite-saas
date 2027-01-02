import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  copyFileSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  mkdirSync,
} from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { Client } from 'pg';
import { startEmbeddedPostgres, replayAllMigrations, type EmbeddedPgHandle } from './support/embeddedPg';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const FRIENDLY_ID_MIGRATION = '20270101000001_daily_order_friendly_id.sql';

function replayMod() {
  const require = createRequire(import.meta.url);
  return require('../../../../scripts/replay-migrations.js') as {
    replay: (args: { dir: string; client: Client }) => Promise<{ applied: number; total: number }>;
  };
}

async function createRestaurant(client: Client, prefix?: string): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    "INSERT INTO public.restaurants (name) VALUES ('Test Restaurant') RETURNING id",
  );
  if (prefix !== undefined) await setPrefix(client, rows[0].id, prefix);
  return rows[0].id;
}

async function setPrefix(client: Client, restaurantId: string, prefix: string): Promise<void> {
  await client.query(
    `INSERT INTO public.restaurant_profile (restaurant_id, order_prefix)
     VALUES ($1, $2)
     ON CONFLICT (restaurant_id) DO UPDATE SET order_prefix = EXCLUDED.order_prefix`,
    [restaurantId, prefix],
  );
}

async function insertOrder(
  client: Client,
  args: {
    restaurantId?: string | null;
    createdAt?: string | null;
    friendlyId?: string | null;
  },
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.orders
       (id, friendly_id, customer_name, customer_phone, delivery_address, items,
        total_amount, payment_method, payment_status, order_status, created_at, restaurant_id)
     VALUES ($1, $2, 'Test Customer', '9000000000', 'Test Address', '[]'::jsonb,
             100, 'cod', 'pending', 'created', $3, $4)`,
    [id, args.friendlyId ?? null, args.createdAt ?? null, args.restaurantId ?? null],
  );
  return id;
}

async function fetchOrder(
  client: Client,
  id: string,
): Promise<{ friendly_id: string; order_day: string }> {
  const { rows } = await client.query<{ friendly_id: string; order_day: string }>(
    `SELECT friendly_id, to_char(order_day, 'YYYY-MM-DD') AS order_day
       FROM public.orders
      WHERE id = $1`,
    [id],
  );
  return rows[0];
}

describe('Order friendly ID — tenant-keyed daily IST serial assigned at insert', () => {
  let pg: EmbeddedPgHandle;

  beforeAll(async () => {
    pg = await startEmbeddedPostgres({ prefix: 'friendly-id-full-', portBase: 56600 });
    const { applied, total } = await replayAllMigrations(pg.client);
    expect(applied).toBe(total);
  }, 300000);

  afterAll(async () => {
    await pg?.stop();
  });

  it('assigns PREFIX-0001, PREFIX-0002 and resets on the next IST day', async () => {
    const restaurantId = await createRestaurant(pg.client, 'TST');

    // 2031-01-05T04:00:00Z = 2031-01-05 09:30 IST
    const first = await insertOrder(pg.client, {
      restaurantId,
      createdAt: '2031-01-05T04:00:00Z',
    });
    const second = await insertOrder(pg.client, {
      restaurantId,
      createdAt: '2031-01-05T05:00:00Z',
    });
    // 2031-01-05T18:30:00Z = 2031-01-06 00:00 IST — a new order day.
    const nextDay = await insertOrder(pg.client, {
      restaurantId,
      createdAt: '2031-01-05T18:30:00Z',
    });

    expect(await fetchOrder(pg.client, first)).toEqual({
      friendly_id: 'TST-0001',
      order_day: '2031-01-05',
    });
    expect((await fetchOrder(pg.client, second)).friendly_id).toBe('TST-0002');
    expect(await fetchOrder(pg.client, nextDay)).toEqual({
      friendly_id: 'TST-0001',
      order_day: '2031-01-06',
    });
  });

  it('resets exactly at IST midnight (23:59:59 vs 00:00:00)', async () => {
    const restaurantId = await createRestaurant(pg.client, 'MID');
    const beforeMidnight = await insertOrder(pg.client, {
      restaurantId,
      createdAt: '2031-02-05T18:29:59Z', // 2031-02-05 23:59:59 IST
    });
    const atMidnight = await insertOrder(pg.client, {
      restaurantId,
      createdAt: '2031-02-05T18:30:00Z', // 2031-02-06 00:00:00 IST
    });

    expect(await fetchOrder(pg.client, beforeMidnight)).toEqual({
      friendly_id: 'MID-0001',
      order_day: '2031-02-05',
    });
    expect(await fetchOrder(pg.client, atMidnight)).toEqual({
      friendly_id: 'MID-0001',
      order_day: '2031-02-06',
    });
  });

  it('keeps prefixes and daily serials isolated per tenant; default prefix is ORD', async () => {
    const tenantA = await createRestaurant(pg.client, 'AAA');
    const tenantB = await createRestaurant(pg.client, 'BBB');
    const tenantDefault = await createRestaurant(pg.client);

    const a1 = await insertOrder(pg.client, {
      restaurantId: tenantA,
      createdAt: '2031-02-10T04:00:00Z',
    });
    const b1 = await insertOrder(pg.client, {
      restaurantId: tenantB,
      createdAt: '2031-02-10T04:01:00Z',
    });
    const a2 = await insertOrder(pg.client, {
      restaurantId: tenantA,
      createdAt: '2031-02-10T04:02:00Z',
    });
    const d1 = await insertOrder(pg.client, {
      restaurantId: tenantDefault,
      createdAt: '2031-02-10T04:03:00Z',
    });

    expect((await fetchOrder(pg.client, a1)).friendly_id).toBe('AAA-0001');
    expect((await fetchOrder(pg.client, a2)).friendly_id).toBe('AAA-0002');
    expect((await fetchOrder(pg.client, b1)).friendly_id).toBe('BBB-0001');
    expect((await fetchOrder(pg.client, d1)).friendly_id).toBe('ORD-0001');
  });

  it('preserves an explicitly supplied friendly_id while still stamping order_day', async () => {
    const restaurantId = await createRestaurant(pg.client, 'EXP');
    const id = await insertOrder(pg.client, {
      restaurantId,
      createdAt: '2031-02-11T04:00:00Z',
      friendlyId: 'MANUAL-77',
    });

    expect(await fetchOrder(pg.client, id)).toEqual({
      friendly_id: 'MANUAL-77',
      order_day: '2031-02-11',
    });
  });

  it('widens past four digits instead of truncating the serial', async () => {
    const restaurantId = await createRestaurant(pg.client, 'WIDE');
    await pg.client.query(
      `INSERT INTO public.order_daily_counters (restaurant_id, order_day, last_serial)
       VALUES ($1, '2031-03-05', 9999)`,
      [restaurantId],
    );

    const id = await insertOrder(pg.client, {
      restaurantId,
      createdAt: '2031-03-05T04:00:00Z',
    });
    expect((await fetchOrder(pg.client, id)).friendly_id).toBe('WIDE-10000');
  });

  it('assigns a unique serial to concurrent inserts for the same tenant', async () => {
    const restaurantId = await createRestaurant(pg.client, 'CONC');
    const { Client: PgClient } = await import('pg');
    const clients = await Promise.all(
      Array.from({ length: 5 }, async () => {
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
      const ids = await Promise.all(
        clients.map((c) =>
          insertOrder(c, { restaurantId, createdAt: '2031-04-05T04:00:00Z' }),
        ),
      );
      const serials: string[] = [];
      for (const id of ids) {
        serials.push((await fetchOrder(pg.client, id)).friendly_id);
      }
      expect(new Set(serials).size).toBe(5);
      expect([...serials].sort()).toEqual([
        'CONC-0001',
        'CONC-0002',
        'CONC-0003',
        'CONC-0004',
        'CONC-0005',
      ]);
    } finally {
      await Promise.all(clients.map((c) => c.end().catch(() => {})));
    }
  });
});

describe('Order friendly ID — additive backfill migration', () => {
  let pg: EmbeddedPgHandle | undefined;
  let tmpDir: string | undefined;

  beforeAll(async () => {
    pg = await startEmbeddedPostgres({ prefix: 'friendly-id-backfill-', portBase: 57100 });
    // Replay every migration EXCEPT the friendly-id one, then insert legacy
    // rows, then apply the migration so its backfill runs against real data.
    tmpDir = mkdtempSync(join(os.tmpdir(), 'friendly-id-prev-'));
    const subDir = join(tmpDir, 'migrations');
    mkdirSync(subDir);
    for (const file of readdirSync(MIGRATIONS_DIR)) {
      if (!file.endsWith('.sql') || file === FRIENDLY_ID_MIGRATION) continue;
      copyFileSync(join(MIGRATIONS_DIR, file), join(subDir, file));
    }
    const result = await replayMod().replay({ dir: subDir, client: pg.client });
    expect(result.applied).toBe(result.total);
  }, 300000);

  afterAll(async () => {
    await pg?.stop();
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  it('fills only blank ids in creation order per tenant/day, keeps existing ids, and seeds counters', async () => {
    const client = pg!.client;
    // Legacy deployments predate the order_prefix column, so the migration
    // backfills with the default prefix; custom prefixes apply after upgrade.
    const tenantA = await createRestaurant(client);
    const tenantB = await createRestaurant(client);

    // Pre-existing explicit id on tenant A, same IST day.
    const existing = await insertOrder(client, {
      restaurantId: tenantA,
      createdAt: '2031-05-05T02:00:00Z',
      friendlyId: 'LEGACY-0005',
    });
    // Blank ids inserted out of chronological order to prove ordering.
    const aLate = await insertOrder(client, {
      restaurantId: tenantA,
      createdAt: '2031-05-05T06:00:00Z',
    });
    const aEarly = await insertOrder(client, {
      restaurantId: tenantA,
      createdAt: '2031-05-05T03:00:00Z',
    });
    const bFirst = await insertOrder(client, {
      restaurantId: tenantB,
      createdAt: '2031-05-05T04:00:00Z',
    });
    const bSecond = await insertOrder(client, {
      restaurantId: tenantB,
      createdAt: '2031-05-05T05:00:00Z',
    });
    // Legacy row with no tenant still gets a serial; null tenant bucket is isolated.
    const nullTenant = await insertOrder(client, {
      restaurantId: null,
      createdAt: '2031-05-05T04:30:00Z',
    });

    const singleDir = join(tmpDir!, 'friendly-id');
    mkdirSync(singleDir, { recursive: true });
    copyFileSync(join(MIGRATIONS_DIR, FRIENDLY_ID_MIGRATION), join(singleDir, FRIENDLY_ID_MIGRATION));
    const applied = await replayMod().replay({ dir: singleDir, client });
    expect(applied.applied).toBe(1);

    expect(await fetchOrder(client, existing)).toEqual({
      friendly_id: 'LEGACY-0005',
      order_day: '2031-05-05',
    });
    expect(await fetchOrder(client, aEarly)).toEqual({
      friendly_id: 'ORD-0006',
      order_day: '2031-05-05',
    });
    expect(await fetchOrder(client, aLate)).toEqual({
      friendly_id: 'ORD-0007',
      order_day: '2031-05-05',
    });
    expect(await fetchOrder(client, bFirst)).toEqual({
      friendly_id: 'ORD-0001',
      order_day: '2031-05-05',
    });
    expect(await fetchOrder(client, bSecond)).toEqual({
      friendly_id: 'ORD-0002',
      order_day: '2031-05-05',
    });
    expect(await fetchOrder(client, nullTenant)).toEqual({
      friendly_id: 'ORD-0001',
      order_day: '2031-05-05',
    });

    // Counters were seeded at the highest used serial: next insert continues,
    // and tenants configured after upgrade pick up their custom prefix.
    await setPrefix(client, tenantA, 'AAA');
    await setPrefix(client, tenantB, 'BBB');
    const aNext = await insertOrder(client, {
      restaurantId: tenantA,
      createdAt: '2031-05-05T07:00:00Z',
    });
    const bNext = await insertOrder(client, {
      restaurantId: tenantB,
      createdAt: '2031-05-05T07:00:00Z',
    });
    expect((await fetchOrder(client, aNext)).friendly_id).toBe('AAA-0008');
    expect((await fetchOrder(client, bNext)).friendly_id).toBe('BBB-0003');
  });
});
