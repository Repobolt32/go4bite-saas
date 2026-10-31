import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const sql = readFileSync(
  resolve('supabase/migrations/20261018000000_lifecycle_pickup_otp.sql'),
  'utf8',
);

describe('lifecycle_pickup_otp migration', () => {
  it('adds awaiting_pickup_otp to the orders status CHECK', () => {
    expect(sql).toMatch(/orders_order_status_check/);
    expect(sql).toContain("'awaiting_pickup_otp'");
    expect(sql).toMatch(/DROP CONSTRAINT IF EXISTS orders_order_status_check/);
  });

  it('adds the awaiting_pickup_otp_at timestamp', () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS awaiting_pickup_otp_at TIMESTAMPTZ/);
  });

  it('creates order_pickup_otps with service-role-only RLS', () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.order_pickup_otps/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toContain('service_role');
    expect(sql).toMatch(/order_id\s+UUID PRIMARY KEY REFERENCES public\.orders\(id\)/);
  });
});
