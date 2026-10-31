// HUNT-002: repeatable rider-ledger reconciliation.
//
// Truth side: rider_settlements rows are truth; riders.total_settled lags
// pre-RPC history (every observed mismatch has ledger_sum > total_settled).
//
// Usage:
//   node scripts/reconcile-rider-ledgers.mjs --check   # exit 1 on drift
//   node scripts/reconcile-rider-ledgers.mjs --fix     # backfill + re-check
//
// Reads SUPABASE_DB_URL from the environment (.env). Never prints secrets.

const RECONCILIATION_SQL = `
SELECT r.id, r.name, r.total_settled, COALESCE(SUM(s.total_amount), 0) AS ledger_sum
FROM riders r LEFT JOIN rider_settlements s ON s.rider_id = r.id
GROUP BY r.id, r.name, r.total_settled
HAVING r.total_settled <> COALESCE(SUM(s.total_amount), 0)
ORDER BY r.id;
`.trim();

const BACKFILL_SQL = `
UPDATE riders r
SET total_settled = t.ledger_sum
FROM (
  SELECT r2.id, COALESCE(SUM(s.total_amount), 0) AS ledger_sum
  FROM riders r2 LEFT JOIN rider_settlements s ON s.rider_id = r2.id
  GROUP BY r2.id
  HAVING r2.total_settled <> COALESCE(SUM(s.total_amount), 0)
) t
WHERE r.id = t.id;
`.trim();

async function findMismatches(client) {
  const { rows } = await client.query(RECONCILIATION_SQL);
  return rows;
}

async function run({ client, fix }) {
  const before = await findMismatches(client);
  if (before.length === 0) {
    console.log('LEDGERS-OK: 0 mismatches');
    return { mismatches: [], fixed: 0 };
  }
  console.log(`LEDGERS-DRIFT: ${before.length} mismatched rider(s)`);
  for (const r of before) {
    console.log(`  ${r.id} ${r.name} settled=${r.total_settled} ledger=${r.ledger_sum}`);
  }
  let fixed = 0;
  if (fix) {
    const res = await client.query(BACKFILL_SQL);
    fixed = res.rowCount ?? 0;
    console.log(`LEDGERS-FIXED: ${fixed} rider row(s) backfilled to ledger sums`);
    const after = await findMismatches(client);
    console.log(`LEDGERS-AFTER: ${after.length} mismatch(es)`);
    if (after.length > 0) throw new Error('backfill did not converge');
    return { mismatches: before, fixed };
  }
  throw new Error('drift detected (run with --fix to backfill)');
}

async function main() {
  const fix = process.argv.includes('--fix');
  const dotenv = require('dotenv');
  dotenv.config();
  const { Client } = require('pg');
  if (!process.env.SUPABASE_DB_URL) throw new Error('SUPABASE_DB_URL is not configured');
  const client = new Client({
    connectionString: process.env.SUPABASE_DB_URL,
    ssl: { rejectUnauthorized: false },
  });
  await client.connect();
  try {
    await run({ client, fix });
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`RECONCILE-FAILED: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { RECONCILIATION_SQL, BACKFILL_SQL, findMismatches, run };
