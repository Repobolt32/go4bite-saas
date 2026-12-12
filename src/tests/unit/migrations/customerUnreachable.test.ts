import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATION = '20261213000000_customer_unreachable.sql';
const SQL = readFileSync(join(process.cwd(), 'supabase', 'migrations', MIGRATION), 'utf8');

describe('S3 — COD / customer-unreachable migration', () => {
  it('is additive and restaurant-neutral', () => {
    expect(SQL).not.toMatch(/DROP\s+TABLE/i);
    expect(SQL).not.toMatch(/DROP\s+COLUMN/i);
    expect(SQL).not.toMatch(/DROP\s+CONSTRAINT/i);
    // No tenant id, slug, or coordinate may be baked into the schema.
    expect(SQL).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });

  it('adds the per-tenant COD and leave-at-door policy columns', () => {
    expect(SQL).toMatch(
      /ALTER TABLE public\.restaurant_settings_v2\s+ADD COLUMN IF NOT EXISTS cod_enabled BOOLEAN NOT NULL DEFAULT true/i,
    );
    expect(SQL).toMatch(
      /ALTER TABLE public\.restaurant_settings_v2\s+ADD COLUMN IF NOT EXISTS leave_at_door_enabled BOOLEAN NOT NULL DEFAULT false/i,
    );
  });

  it('adds per-tenant, per-phone prepaid-only fields and preserves them on order upsert', () => {
    for (const column of [
      'prepaid_only BOOLEAN NOT NULL DEFAULT false',
      'prepaid_only_at TIMESTAMPTZ',
      'prepaid_only_order_id UUID',
      'prepaid_only_reset_at TIMESTAMPTZ',
      'prepaid_only_reset_by TEXT',
    ]) {
      expect(SQL).toContain(column);
    }
    expect(SQL).toMatch(
      /CREATE INDEX IF NOT EXISTS idx_customers_tenant_prepaid_only[\s\S]*?\(restaurant_id, prepaid_only\)/i,
    );
  });

  it('records leave-at-door proof on the order', () => {
    expect(SQL).toContain('leave_at_door_at TIMESTAMPTZ');
    expect(SQL).toContain('leave_at_door_lat DOUBLE PRECISION');
    expect(SQL).toContain('leave_at_door_lng DOUBLE PRECISION');
  });

  it('adds a return clock, backfills it unambiguously, and never force-closes a deferred return', () => {
    expect(SQL).toMatch(/ADD COLUMN IF NOT EXISTS clock_started_at TIMESTAMPTZ/i);
    expect(SQL).toMatch(
      /UPDATE public\.order_returns\s+SET clock_started_at = created_at\s+WHERE clock_started_at IS NULL/i,
    );
    expect(SQL).toMatch(
      /clock_started_at IS NOT NULL[\s\S]*?clock_started_at < now\(\) - \(COALESCE\(p_timeout_minutes, 20\) \|\| ' minutes'\)::INTERVAL/i,
    );
  });

  it('creates the tenant-owned report table with one open report per order and deny-all RLS', () => {
    expect(SQL).toMatch(/CREATE TABLE IF NOT EXISTS public\.order_unreachable_reports/i);
    expect(SQL).toMatch(/restaurant_id\s+UUID NOT NULL REFERENCES public\.restaurants\(id\)/i);
    expect(SQL).toMatch(/report_kind\s+TEXT NOT NULL[\s\S]*?CHECK \(report_kind IN \('unreachable','refused'\)\)/i);
    expect(SQL).toMatch(
      /status\s+TEXT NOT NULL DEFAULT 'open'[\s\S]*?CHECK \(status IN \('open','reached','cancelled','leave_at_door','owner_resolved'\)\)/i,
    );
    expect(SQL).toMatch(
      /CREATE UNIQUE INDEX IF NOT EXISTS order_unreachable_reports_one_open_per_order\s+ON public\.order_unreachable_reports \(order_id\)\s+WHERE status = 'open'/i,
    );
    expect(SQL).toMatch(/ALTER TABLE public\.order_unreachable_reports ENABLE ROW LEVEL SECURITY/i);
    expect(SQL).toMatch(/REVOKE ALL ON public\.order_unreachable_reports FROM PUBLIC, anon, authenticated/i);
    expect(SQL).toMatch(/GRANT ALL ON public\.order_unreachable_reports TO service_role/i);
  });

  it('pins every new RPC to the tenant and the active rider membership', () => {
    for (const fn of [
      'record_customer_call',
      'open_unreachable_report',
      'mark_customer_reached',
      'record_unreachable_retry',
      'resolve_customer_unreachable',
      'deliver_order_leave_at_door',
    ]) {
      expect(SQL).toMatch(
        new RegExp(
          `CREATE OR REPLACE FUNCTION public\\.${fn}\\([\\s\\S]*?p_restaurant_id UUID`,
          'i',
        ),
      );
    }
    // Every rider-path function asserts an active membership at the tenant.
    expect(SQL.match(/m\.restaurant_id = p_restaurant_id/g)?.length ?? 0).toBeGreaterThanOrEqual(4);
    expect(SQL).toMatch(/SET search_path = public, pg_temp/i);
  });

  it('applies the cancellation atomically: order, rider pay, return, report, and prepaid flag', () => {
    expect(SQL).toMatch(
      /UPDATE public\.orders\s+SET order_status = 'cancelled',\s+cancelled_by = 'customer_unreachable'/i,
    );
    expect(SQL).toMatch(/cancellation_stage = 3/i);
    expect(SQL).toMatch(/payment_status IN \('paid', 'requires_refund'\)/i);
    expect(SQL).toMatch(
      /INSERT INTO public\.order_returns \([\s\S]*?return_leg_earning,[\s\S]*?clock_started_at[\s\S]*?ON CONFLICT \(order_id\) DO NOTHING/i,
    );
    expect(SQL).toMatch(/UPDATE public\.order_unreachable_reports\s+SET status = v_resolution/i);
    expect(SQL).toMatch(
      /INSERT INTO public\.customers \([\s\S]*?prepaid_only, prepaid_only_at, prepaid_only_order_id[\s\S]*?ON CONFLICT \(restaurant_id, phone\) DO UPDATE/i,
    );
  });

  it('narrows the batch stop-2 guard to delivered or an open unreachable report', () => {
    const deliverOrder = SQL.slice(SQL.indexOf('CREATE OR REPLACE FUNCTION public.deliver_order('));
    expect(deliverOrder).toMatch(/v_first_stop_status IS DISTINCT FROM 'delivered'/i);
    expect(deliverOrder).toMatch(
      /FROM public\.order_unreachable_reports r[\s\S]*?r\.status = 'open'[\s\S]*?r\.reported_at IS NOT NULL[\s\S]*?f\.batch_index = 1/i,
    );
    // Delivering stop 2 starts the deferred return clock for stop 1.
    expect(deliverOrder).toMatch(/SET clock_started_at = now\(\)/i);
  });

  it('makes leave-at-door prepaid-only and proof-bearing', () => {
    const fn = SQL.slice(
      SQL.indexOf('CREATE OR REPLACE FUNCTION public.deliver_order_leave_at_door('),
    );
    expect(fn).toMatch(/payment_method = 'cod'[\s\S]*?RAISE EXCEPTION 'Leave at door is prepaid only'/i);
    expect(fn).toMatch(/leave_at_door_enabled = true/i);
    expect(fn).toMatch(/leave_at_door_authorized_at IS NOT NULL/i);
    expect(fn).toMatch(/leave_at_door_at = now\(\)/i);
    expect(fn).toMatch(/leave_at_door_lat = p_lat/i);
    expect(fn).toMatch(/pickup_otp_verified_at IS NULL/i);
  });
});
