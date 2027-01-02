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
import { startEmbeddedPostgres, type EmbeddedPgHandle } from './support/embeddedPg';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const MIGRATION = '20270101001800_dish_ratings_tenancy.sql';

function replayMod() {
  const require = createRequire(import.meta.url);
  return require('../../../../scripts/replay-migrations.js') as {
    replay: (args: { dir: string; client: Client }) => Promise<{ applied: number; total: number }>;
  };
}

async function createRestaurant(client: Client, name = 'Test Restaurant'): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    'INSERT INTO public.restaurants (name) VALUES ($1) RETURNING id',
    [name],
  );
  return rows[0].id;
}

async function createMenuItem(
  client: Client,
  restaurantId: string | null,
  name: string,
): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    'INSERT INTO public.menu_items (name, price, restaurant_id) VALUES ($1, 100, $2) RETURNING id',
    [name, restaurantId],
  );
  return rows[0].id;
}

async function insertOrder(client: Client, restaurantId: string | null): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.orders
       (id, customer_name, customer_phone, delivery_address, items,
        total_amount, payment_method, payment_status, order_status, restaurant_id)
     VALUES ($1, 'Test Customer', '9000000000', 'Test Address', '[]'::jsonb,
             100, 'cod', 'pending', 'delivered', $2)`,
    [id, restaurantId],
  );
  return id;
}

async function insertLegacyRating(
  client: Client,
  orderId: string,
  menuItemId: string,
  rating: number,
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.dish_ratings (id, order_id, menu_item_id, rating)
     VALUES ($1, $2, $3, $4)`,
    [id, orderId, menuItemId, rating],
  );
  return id;
}

async function insertTenantRating(
  client: Client,
  args: {
    tenantId: string;
    menuItemId: string;
    rating: number;
    orderTenantId?: string | null;
  },
): Promise<string> {
  const orderId = await insertOrder(
    client,
    args.orderTenantId === undefined ? args.tenantId : args.orderTenantId,
  );
  const id = randomUUID();
  await client.query(
    `INSERT INTO public.dish_ratings (id, order_id, menu_item_id, rating, restaurant_id)
     VALUES ($1, $2, $3, $4, $5)`,
    [id, orderId, args.menuItemId, args.rating, args.tenantId],
  );
  return id;
}

interface StatRow {
  menu_item_id: string;
  average: string;
  rating_count: number;
}

async function stats(
  client: Client,
  tenantId: string,
  minCount: number,
): Promise<Array<{ menuItemId: string; average: number; count: number }>> {
  const { rows } = await client.query<StatRow>(
    `SELECT menu_item_id, average, rating_count
       FROM public.get_dish_rating_stats($1, $2)
      ORDER BY rating_count, menu_item_id`,
    [tenantId, minCount],
  );
  return rows.map((r) => ({
    menuItemId: r.menu_item_id,
    average: Number(r.average),
    count: Number(r.rating_count),
  }));
}

describe('dish_ratings tenant ownership and average-only stats RPC', () => {
  let pg: EmbeddedPgHandle;
  let tmpDir: string;
  let legacyFromOrder: string;
  let legacyFromMenuItem: string;
  let legacyOrphan: string;
  let legacyOrderWins: string;
  let legacyTenantA: string;
  let legacyTenantB: string;

  beforeAll(async () => {
    pg = await startEmbeddedPostgres({ prefix: 'dish-ratings-tenancy-', portBase: 57700 });
    tmpDir = mkdtempSync(join(os.tmpdir(), 'dish-ratings-prev-'));

    // Replay every migration except this one, insert legacy rows without
    // restaurant_id, then apply this migration so its backfill runs on data.
    const prevDir = join(tmpDir, 'migrations');
    mkdirSync(prevDir);
    for (const file of readdirSync(MIGRATIONS_DIR)) {
      if (!file.endsWith('.sql') || file === MIGRATION) continue;
      copyFileSync(join(MIGRATIONS_DIR, file), join(prevDir, file));
    }
    const before = await replayMod().replay({ dir: prevDir, client: pg.client });
    expect(before.applied).toBe(before.total);

    const client = pg.client;
    legacyTenantA = await createRestaurant(client, 'Legacy A');
    legacyTenantB = await createRestaurant(client, 'Legacy B');
    const menuA = await createMenuItem(client, legacyTenantA, 'Legacy Dish A');
    const menuB = await createMenuItem(client, legacyTenantB, 'Legacy Dish B');
    const menuNoTenant = await createMenuItem(client, null, 'Legacy Dish No Tenant');
    const orderA = await insertOrder(client, legacyTenantA);
    const orderNoTenant = await insertOrder(client, null);

    legacyFromOrder = await insertLegacyRating(client, orderA, menuA, 5);
    legacyOrderWins = await insertLegacyRating(client, orderA, menuB, 4);
    legacyFromMenuItem = await insertLegacyRating(client, orderNoTenant, menuB, 4);
    legacyOrphan = await insertLegacyRating(client, orderNoTenant, menuNoTenant, 3);

    const oursDir = join(tmpDir, 'migrations-ours');
    mkdirSync(oursDir);
    copyFileSync(join(MIGRATIONS_DIR, MIGRATION), join(oursDir, MIGRATION));
    const applied = await replayMod().replay({ dir: oursDir, client });
    expect(applied.applied).toBe(1);
  }, 300000);

  afterAll(async () => {
    await pg?.stop();
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  });

  it('adds a nullable restaurant_id FK column and preserves existing indexes', async () => {
    const client = pg.client;
    const column = await client.query<{ data_type: string; is_nullable: string }>(
      `SELECT data_type, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'dish_ratings'
          AND column_name = 'restaurant_id'`,
    );
    expect(column.rows).toEqual([{ data_type: 'uuid', is_nullable: 'YES' }]);

    const fk = await client.query<{ def: string }>(
      `SELECT pg_get_constraintdef(c.oid) AS def
         FROM pg_constraint c
         JOIN pg_class t ON t.oid = c.conrelid
        WHERE t.relname = 'dish_ratings'
          AND c.contype = 'f'
          AND pg_get_constraintdef(c.oid) ILIKE '%(restaurant_id)%'`,
    );
    expect(fk.rows.some((r) => /REFERENCES restaurants\(id\)/i.test(r.def))).toBe(true);

    const indexes = await client.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = 'dish_ratings'`,
    );
    const byName = new Map(indexes.rows.map((r) => [r.indexname, r.indexdef]));
    expect(
      byName.get('idx_dish_ratings_restaurant_menu_created'),
    ).toMatch(/\(restaurant_id, menu_item_id, created_at DESC\)/);
    // Additive: the existing unique/deleted guards remain in place.
    expect(byName.has('idx_dish_ratings_order_item')).toBe(true);
    expect(byName.has('idx_dish_ratings_order_deleted')).toBe(true);
  });

  it('backfills legacy rows from the parent order first, then menu_items fallback', async () => {
    const client = pg.client;
    const read = async (id: string) => {
      const { rows } = await client.query<{ restaurant_id: string | null }>(
        'SELECT restaurant_id FROM public.dish_ratings WHERE id = $1',
        [id],
      );
      return rows[0].restaurant_id;
    };

    expect(await read(legacyFromOrder)).toBe(legacyTenantA);
    // Parent order wins even when the menu item belongs elsewhere.
    expect(await read(legacyOrderWins)).toBe(legacyTenantA);
    // Order has no tenant: fall back to the dish's tenant.
    expect(await read(legacyFromMenuItem)).toBe(legacyTenantB);
    // Neither has a tenant: never guess, stay NULL.
    expect(await read(legacyOrphan)).toBeNull();
  });

  it('stats RPC is SECURITY INVOKER, returns only three aggregate columns, and is service_role only', async () => {
    const client = pg.client;
    const fn = await client.query<{
      prosecdef: boolean;
      result: string;
      args: string;
    }>(
      `SELECT p.prosecdef,
              pg_get_function_result(p.oid) AS result,
              pg_get_function_identity_arguments(p.oid) AS args
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'get_dish_rating_stats'`,
    );
    expect(fn.rows).toHaveLength(1);
    expect(fn.rows[0].prosecdef).toBe(false);
    expect(fn.rows[0].args).toMatch(/p_restaurant_id uuid/i);
    expect(fn.rows[0].args).toMatch(/p_min_count integer/i);
    expect(fn.rows[0].result).toMatch(/menu_item_id uuid/i);
    expect(fn.rows[0].result).toMatch(/average numeric/i);
    expect(fn.rows[0].result).toMatch(/rating_count integer/i);
    expect(fn.rows[0].result).not.toMatch(/comment|created_at|trend|distribution/i);

    for (const role of ['anon', 'authenticated']) {
      const priv = await client.query<{ allowed: boolean }>(
        `SELECT has_function_privilege($1, 'public.get_dish_rating_stats(uuid, integer)', 'EXECUTE') AS allowed`,
        [role],
      );
      expect(priv.rows[0].allowed).toBe(false);
    }
    const service = await client.query<{ allowed: boolean }>(
      `SELECT has_function_privilege('service_role', 'public.get_dish_rating_stats(uuid, integer)', 'EXECUTE') AS allowed`,
    );
    expect(service.rows[0].allowed).toBe(true);

    const publicGrant = await client.query<{ count: number }>(
      `SELECT count(*)::int AS count
         FROM pg_proc p
         JOIN pg_namespace n ON n.oid = p.pronamespace
         CROSS JOIN LATERAL aclexplode(p.proacl) a
        WHERE n.nspname = 'public'
          AND p.proname = 'get_dish_rating_stats'
          AND a.grantee = 0
          AND a.privilege_type = 'EXECUTE'`,
    );
    expect(publicGrant.rows[0].count).toBe(0);
  });

  it('anonymous and authenticated callers are denied; service_role executes the invoker RPC', async () => {
    const client = pg.client;
    const tenant = await createRestaurant(client, 'Role Check');
    const dish = await createMenuItem(client, tenant, 'Role Dish');
    await insertTenantRating(client, { tenantId: tenant, menuItemId: dish, rating: 5 });
    await insertTenantRating(client, { tenantId: tenant, menuItemId: dish, rating: 4 });
    await insertTenantRating(client, { tenantId: tenant, menuItemId: dish, rating: 3 });

    for (const role of ['anon', 'authenticated']) {
      await client.query(`SET ROLE ${role}`);
      try {
        await expect(
          client.query('SELECT * FROM public.get_dish_rating_stats($1, $2)', [tenant, 3]),
        ).rejects.toThrow(/permission denied/i);
      } finally {
        await client.query('RESET ROLE');
      }
    }

    await client.query('SET ROLE service_role');
    try {
      const { rows } = await client.query<Record<string, unknown>>(
        'SELECT * FROM public.get_dish_rating_stats($1, $2)',
        [tenant, 3],
      );
      expect(rows).toHaveLength(1);
      expect(Object.keys(rows[0]).sort()).toEqual(['average', 'menu_item_id', 'rating_count']);
      expect(Number(rows[0].average)).toBe(4);
      expect(Number(rows[0].rating_count)).toBe(3);
    } finally {
      await client.query('RESET ROLE');
    }
  });

  it('matches worked fixtures for 1, 3 and 100 ratings and applies the threshold in SQL', async () => {
    const client = pg.client;
    const tenant = await createRestaurant(client, 'Parity');
    const dishOne = await createMenuItem(client, tenant, 'One rating');
    const dishThree = await createMenuItem(client, tenant, 'Three ratings');
    const dishRound = await createMenuItem(client, tenant, 'Rounding');
    const dishHundred = await createMenuItem(client, tenant, 'Hundred ratings');

    await insertTenantRating(client, { tenantId: tenant, menuItemId: dishOne, rating: 4 });
    for (const rating of [4, 5, 3]) {
      await insertTenantRating(client, { tenantId: tenant, menuItemId: dishThree, rating });
    }
    for (const rating of [5, 5, 4]) {
      await insertTenantRating(client, { tenantId: tenant, menuItemId: dishRound, rating });
    }
    // 60 five-star + 40 four-star = 460 / 100 = 4.6
    await client.query(
      `WITH src AS (
         SELECT gen_random_uuid() AS oid, g AS n FROM generate_series(1, 100) g
       ), ins AS (
         INSERT INTO public.orders
           (id, customer_name, customer_phone, delivery_address, items,
            total_amount, payment_method, payment_status, order_status, restaurant_id)
         SELECT oid, 'Test', '9000000000', 'Addr', '[]'::jsonb, 100, 'cod', 'pending', 'delivered', $1
         FROM src
         RETURNING id
       )
       INSERT INTO public.dish_ratings (order_id, menu_item_id, rating, restaurant_id)
       SELECT ins.id, $2, CASE WHEN src.n <= 60 THEN 5 ELSE 4 END, $1
       FROM ins JOIN src ON src.oid = ins.id`,
      [tenant, dishHundred],
    );

    const atThree = await stats(client, tenant, 3);
    const byItem = new Map(atThree.map((r) => [r.menuItemId, { average: r.average, count: r.count }]));
    expect(byItem.get(dishOne)).toBeUndefined(); // 1 rating < threshold 3
    expect(byItem.get(dishThree)).toEqual({ average: 4, count: 3 });
    expect(byItem.get(dishRound)).toEqual({ average: 4.7, count: 3 });
    expect(byItem.get(dishHundred)).toEqual({ average: 4.6, count: 100 });
    expect(atThree).toHaveLength(3);

    const atOne = await stats(client, tenant, 1);
    expect(atOne.find((r) => r.menuItemId === dishOne)).toEqual({
      menuItemId: dishOne,
      average: 4,
      count: 1,
    });

    const atFour = await stats(client, tenant, 4);
    expect(atFour.map((r) => r.menuItemId)).toEqual([dishHundred]);

    const atFifty = await stats(client, tenant, 50);
    expect(atFifty.map((r) => r.menuItemId)).toEqual([dishHundred]);

    // The RPC clamps the threshold to the app's 1..50 range too.
    const atHundredOne = await stats(client, tenant, 101);
    expect(atHundredOne).toEqual(atFifty);

    const atZero = await stats(client, tenant, 0);
    expect(atZero).toEqual(atOne);
  });

  it('keeps tenants isolated even when rows share a menu item id or orders cross tenants', async () => {
    const client = pg.client;
    const tenantD = await createRestaurant(client, 'Tenant D');
    const tenantE = await createRestaurant(client, 'Tenant E');
    const dishD = await createMenuItem(client, tenantD, 'Dish D');
    const dishE = await createMenuItem(client, tenantE, 'Dish E');

    for (const rating of [5, 5, 5]) {
      await insertTenantRating(client, { tenantId: tenantD, menuItemId: dishD, rating });
    }
    // Tenant E has its own dish and also a stray rating row for tenant D's dish.
    await insertTenantRating(client, { tenantId: tenantE, menuItemId: dishE, rating: 1 });
    await insertTenantRating(client, { tenantId: tenantE, menuItemId: dishE, rating: 2 });
    await insertTenantRating(client, { tenantId: tenantE, menuItemId: dishE, rating: 2 });
    await insertTenantRating(client, { tenantId: tenantE, menuItemId: dishD, rating: 1 });

    const rowsD = await stats(client, tenantD, 3);
    expect(rowsD).toEqual([{ menuItemId: dishD, average: 5, count: 3 }]);
    expect(rowsD.some((r) => r.menuItemId === dishE)).toBe(false);

    const rowsE = await stats(client, tenantE, 3);
    expect(rowsE).toEqual([{ menuItemId: dishE, average: 1.7, count: 3 }]);
    expect(rowsE.some((r) => r.menuItemId === dishD)).toBe(false);

    // The stray tenant E row for dish D is visible only in tenant E's own scope.
    const rowsELowThreshold = await stats(client, tenantE, 1);
    expect(rowsELowThreshold.find((r) => r.menuItemId === dishD)).toEqual({
      menuItemId: dishD,
      average: 1,
      count: 1,
    });
  });
});
