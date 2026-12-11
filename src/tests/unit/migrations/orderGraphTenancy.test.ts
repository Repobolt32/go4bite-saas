import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');
const FILE = '20261210000000_order_graph_tenancy.sql';
const sql = readFileSync(join(MIGRATIONS_DIR, FILE), 'utf8');
const executableSql = sql
  .split('\n')
  .filter((line) => !line.trim().startsWith('--'))
  .join('\n');

// Split literals so this test file does not itself trip the template-drift gate.
const FORBIDDEN_BRAND_LITERALS = [
  ['91', '9876543210'].join(''),
  ['98765', '43210'].join(' '),
  ['Ga', 'ya'].join(''),
  ['goo', 'drest-claude'].join(''),
];

describe('S1-01 — tenant-owned order graph migration', () => {
  it('is applied after the bootstrap migrations, directly before S1-02, and is restaurant-neutral', () => {
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
    const index = files.indexOf(FILE);
    expect(index).toBeGreaterThan(0);
    // S1-02 adds the additive paid_at migration immediately after this one.
    expect(files[index + 1]).toBe('20261210000001_orders_paid_at.sql');
    expect(executableSql).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i
    );
    for (const literal of FORBIDDEN_BRAND_LITERALS) {
      expect(executableSql.toLowerCase()).not.toContain(literal.toLowerCase());
    }
    expect(executableSql).not.toMatch(/\d{1,3}\.\d{3,}\s*,\s*\d{1,3}\.\d{3,}/);
  });

  it('gives order_items, payments and customers a tenant FK column', () => {
    for (const table of ['order_items', 'payments', 'customers']) {
      expect(executableSql).toMatch(
        new RegExp(
          `ALTER TABLE public\\.${table}\\s+ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES public\\.restaurants\\(id\\)`,
          'i'
        )
      );
      expect(executableSql).toMatch(
        new RegExp(`CREATE INDEX IF NOT EXISTS idx_${table}_restaurant_id`, 'i')
      );
    }
  });

  it('enforces child tenant = parent order tenant through composite FKs', () => {
    expect(executableSql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS orders_id_restaurant_id_key\s+ON public\.orders \(id, restaurant_id\)/i
    );
    for (const constraint of [
      'order_items_order_restaurant_fkey',
      'payments_order_restaurant_fkey',
    ]) {
      expect(executableSql).toMatch(new RegExp(`ADD CONSTRAINT ${constraint}`, 'i'));
      expect(executableSql).toMatch(
        /FOREIGN KEY \(order_id, restaurant_id\)\s+REFERENCES public\.orders \(id, restaurant_id\)/i
      );
    }
  });

  it('replaces the global customer phone unique with (restaurant_id, phone)', () => {
    expect(executableSql).toMatch(/DROP CONSTRAINT %I/i);
    expect(executableSql).toMatch(/DROP INDEX IF EXISTS public\.%I/i);
    expect(executableSql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS customers_restaurant_id_phone_key\s+ON public\.customers \(restaurant_id, phone\)/i
    );
    expect(executableSql).toMatch(/ON CONFLICT \(restaurant_id, phone\) DO UPDATE/i);
  });

  it('replaces the global idempotency unique with a per-tenant partial unique', () => {
    expect(executableSql).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS orders_restaurant_idempotency\s+ON public\.orders \(restaurant_id, idempotency_key\)\s+WHERE idempotency_key IS NOT NULL/i
    );
  });

  it('backfills child tenants only from unambiguous parent orders', () => {
    expect(executableSql).toMatch(
      /UPDATE public\.order_items oi\s+SET restaurant_id = o\.restaurant_id\s+FROM public\.orders o\s+WHERE oi\.order_id = o\.id\s+AND oi\.restaurant_id IS NULL\s+AND o\.restaurant_id IS NOT NULL/i
    );
    expect(executableSql).toMatch(
      /UPDATE public\.payments p\s+SET restaurant_id = o\.restaurant_id\s+FROM public\.orders o\s+WHERE p\.order_id = o\.id\s+AND p\.restaurant_id IS NULL\s+AND o\.restaurant_id IS NOT NULL/i
    );
    // Customers have no parent-order relationship; guessing would cross tenants.
    expect(executableSql).not.toMatch(/UPDATE public\.customers/i);
    // The immutability trigger is paused only for tenant metadata backfill.
    expect(executableSql).toMatch(
      /DISABLE TRIGGER trg_order_items_immutable[\s\S]*ENABLE TRIGGER trg_order_items_immutable/i
    );
  });

  it('keeps NOT NULL enforcement out of this ticket (S6)', () => {
    expect(executableSql).not.toMatch(/SET NOT NULL/i);
    expect(executableSql).not.toMatch(/ALTER COLUMN restaurant_id TYPE/i);
  });

  it('rewrites order creation to take the server tenant only', () => {
    expect(executableSql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.create_order_with_items\(\s*p_order JSONB,\s*p_items JSONB,\s*p_restaurant_id UUID\s*\)/i
    );
    expect(executableSql).toMatch(
      /IF p_restaurant_id IS NULL THEN\s+RAISE EXCEPTION 'create_order_with_items: p_restaurant_id is required'/i
    );
    expect(executableSql).toMatch(/does not match request tenant/);
    expect(executableSql).toMatch(
      /INSERT INTO public\.orders \([\s\S]*?restaurant_id[\s\S]*?p_restaurant_id,/i
    );
    expect(executableSql).toMatch(
      /INSERT INTO public\.order_items \(order_id, restaurant_id, menu_item_id, price_at_order, quantity\)\s+SELECT v_order_id,\s+p_restaurant_id,/i
    );
    expect(executableSql).toMatch(
      /WHERE restaurant_id = p_restaurant_id\s+AND idempotency_key = v_idempotency_key/
    );
    // Legacy 2-arg calls cannot create an order without a resolved tenant.
    expect(executableSql).toMatch(
      /CREATE OR REPLACE FUNCTION public\.create_order_with_items\(\s*p_order JSONB,\s*p_items JSONB\s*\)/i
    );
    expect(executableSql).toMatch(
      /RAISE EXCEPTION 'create_order_with_items: p_restaurant_id is required \(tenant must be resolved server-side\)'/i
    );
  });

  it('grants order creation to service_role only, with a pinned search_path', () => {
    expect(executableSql).toMatch(
      /REVOKE ALL ON FUNCTION public\.create_order_with_items\(jsonb, jsonb, uuid\)\s+FROM PUBLIC, anon, authenticated/i
    );
    expect(executableSql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.create_order_with_items\(jsonb, jsonb, uuid\)\s+TO service_role/i
    );
    expect(executableSql).toMatch(/SECURITY DEFINER[\s\S]*?SET search_path = public/i);
  });

  it('is additive: no table/column drops, truncation or data deletion', () => {
    expect(executableSql).not.toMatch(/DROP TABLE/i);
    expect(executableSql).not.toMatch(/DROP COLUMN/i);
    expect(executableSql).not.toMatch(/TRUNCATE/i);
    expect(executableSql).not.toMatch(/DELETE FROM/i);
  });

  it('S1-09: enables the static gate for the order graph and the tenant-aware order RPC', () => {
    const gate = readFileSync(join(process.cwd(), 'scripts', 'check-tenant-scoping.mjs'), 'utf8');
    const tables = /const TENANT_TABLES = \[([\s\S]*?)\];/.exec(gate)?.[1] ?? '';
    for (const table of ['orders', 'order_items', 'payments', 'order_returns']) {
      expect(tables).toContain(`'${table}'`);
    }
    const rpcs = /const TENANT_RPCS = \[([\s\S]*?)\];/.exec(gate)?.[1] ?? '';
    expect(rpcs).toContain(`'create_order_with_items'`);
  });

  it('is in the migration runner allowlist', () => {
    const runner = readFileSync(join(process.cwd(), 'scripts', 'apply_migrations.mjs'), 'utf8');
    expect(runner).toContain(`supabase/migrations/${FILE}`);
  });
});
