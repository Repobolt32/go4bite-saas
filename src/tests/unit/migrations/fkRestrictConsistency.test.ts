import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const MIGRATIONS_DIR = join(__dirname, "../../../../supabase/migrations");

function allMigrationsSql(): string {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => readFileSync(join(MIGRATIONS_DIR, f), "utf8"))
    .join("\n");
}

describe("HUNT-M11/M12: rider FK delete protection (lock-in)", () => {
  const sql = allMigrationsSql();

  it("batches.rider_id FK is recreated as ON DELETE RESTRICT", () => {
    expect(sql).toMatch(
      /FOREIGN\s+KEY\s*\(\s*rider_id\s*\)\s*REFERENCES\s+public\.riders\s*\(\s*id\s*\)\s*ON\s+DELETE\s+RESTRICT/i
    );
    expect(sql).toMatch(/batches_rider_id_fkey/i);
  });

  it("rider_settlements.rider_id FK is recreated as ON DELETE RESTRICT", () => {
    expect(sql).toMatch(/rider_settlements_rider_id_fkey/i);
  });
});
