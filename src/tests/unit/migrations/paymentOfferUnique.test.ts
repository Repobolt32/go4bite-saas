import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATIONS_DIR = join(__dirname, "../../../../supabase/migrations");

const FILE = "20260917030000_wave_g_payment_offer_unique.sql";

describe("migration 20260917030000 (BUG-032 + BUG-029 DB half)", () => {
  let sql: string;
  try {
    sql = readFileSync(join(MIGRATIONS_DIR, FILE), "utf8");
  } catch {
    sql = "";
  }

  it("exists", () => {
    expect(sql).not.toBe("");
  });

  it("BUG-032: creates UNIQUE index on orders(razorpay_order_id)", () => {
    expect(sql).toMatch(
      /CREATE\s+UNIQUE\s+INDEX\s+(?:CONCURRENTLY\s+)?(?:IF\s+NOT\s+EXISTS\s+)?\S*\s+ON\s+public\.orders\s*\(\s*razorpay_order_id\s*\)/i
    );
  });

  it("BUG-032: index name is orders_razorpay_order_id_key", () => {
    expect(sql).toMatch(
      /CREATE\s+UNIQUE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?orders_razorpay_order_id_key\s+ON\s+public\.orders\s*\(\s*razorpay_order_id\s*\)/i
    );
  });

  it("BUG-029: creates partial UNIQUE index offers(type) WHERE active", () => {
    expect(sql).toMatch(
      /CREATE\s+UNIQUE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\S+\s+ON\s+public\.offers\s*\(\s*type\s*\)\s+WHERE\s+active/i
    );
  });
});
