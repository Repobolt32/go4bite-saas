import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const sql = readFileSync(resolve('supabase/migrations/20261018000200_lifecycle_order_returns.sql'), 'utf8');

describe('lifecycle_order_returns migration', () => {
  it('creates the order_returns table with a status guard', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.order_returns/);
    expect(sql).toMatch(/order_id\s+UUID NOT NULL UNIQUE REFERENCES public\.orders\(id\)/);
    expect(sql).toMatch(/status\s+TEXT NOT NULL DEFAULT 'pending'/);
    expect(sql).toMatch(/CHECK \(status IN \('pending','returned','force_closed'\)\)/);
    expect(sql).toMatch(/return_leg_earning NUMERIC\(10,2\) NOT NULL DEFAULT 0/);
  });

  it('locks the table down to the service role', () => {
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/service_role/);
    expect(sql).toMatch(/REVOKE ALL ON public\.order_returns FROM PUBLIC, anon, authenticated/);
  });

  it('provides a pinned SECURITY DEFINER force-close sweep function', () => {
    expect(sql).toMatch(/FUNCTION public\.force_close_stale_returns/);
    expect(sql).toMatch(/SECURITY DEFINER/);
    expect(sql).toMatch(/SET search_path = public/);
    expect(sql).toMatch(/'force_closed'/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.force_close_stale_returns\(INTEGER\) TO service_role/);
  });
});
