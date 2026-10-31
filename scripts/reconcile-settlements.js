// HUNT-003: repeatable historical-settlement reconciliation.
//
// Recompute logic mirrors src/app/actions/settlementActions.ts exactly:
//   Σ rider_earning over delivered, non-deleted orders in the IST week window
//   with totalBonus = 0 (no nightly bonus — slab payout has none).
//
// Truth side: recomputed values are truth (stored rows predate the bonus-aware
// settle path and all carry total_bonus=0). --fix overwrites stored rows, then
// re-checks to 0 mismatches. Riders' total_settled ledgers are re-converged
// afterwards with scripts/reconcile-rider-ledgers.js --fix.
//
// Usage:
//   node scripts/reconcile-settlements.js --check   # exit 1 on drift
//   node scripts/reconcile-settlements.js --fix     # backfill + re-check
//
// Reads SUPABASE_DB_URL from the environment (.env). Never prints secrets.

function recomputeSettlement(orders) {
  let totalDeliveries = 0;
  let totalEarnings = 0;
  for (const order of orders) {
    totalDeliveries += 1;
    totalEarnings += Number(order.rider_earning) || 0;
  }
  return {
    totalDeliveries,
    totalEarnings,
    totalBonus: 0,
    totalAmount: totalEarnings,
  };
}

function istDatePart(value) {
  return new Date(new Date(value).getTime() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
}

async function loadSettlements(client) {
  const { rows } = await client.query(
    `SELECT rider_id, week_start, week_end, total_deliveries, total_earnings, total_bonus, total_amount
     FROM rider_settlements ORDER BY week_start, rider_id`
  );
  return rows;
}

async function loadWeekOrders(client, riderId, weekStart, weekEnd) {
  const startIso = new Date(`${weekStart}T00:00:00+05:30`).toISOString();
  const endIso = new Date(`${weekEnd}T23:59:59+05:30`).toISOString();
  const { rows } = await client.query(
    `SELECT rider_earning, delivered_at, batch_id FROM orders
     WHERE deleted_at IS NULL AND order_status = 'delivered' AND rider_id = $1
       AND delivered_at >= $2 AND delivered_at <= $3
     ORDER BY delivered_at ASC`,
    [riderId, startIso, endIso]
  );
  return rows;
}

function same(a, b) {
  return (
    Number(a.total_deliveries) === b.totalDeliveries &&
    Number(a.total_earnings) === b.totalEarnings &&
    Number(a.total_bonus) === b.totalBonus &&
    Number(a.total_amount) === b.totalAmount
  );
}

async function findMismatches(client) {
  const out = [];
  for (const s of await loadSettlements(client)) {
    const weekStart = istDatePart(s.week_start);
    const weekEnd = istDatePart(s.week_end);
    const orders = await loadWeekOrders(client, s.rider_id, weekStart, weekEnd);
    const recomputed = recomputeSettlement(orders);
    if (!same(s, recomputed)) {
      out.push({ stored: s, weekStart, weekEnd, recomputed, orderCount: orders.length });
    }
  }
  return out;
}

async function run({ client, fix }) {
  const before = await findMismatches(client);
  if (before.length === 0) {
    console.log('SETTLEMENTS-OK: 0 mismatches');
    return { mismatches: [], fixed: 0 };
  }
  console.log(`SETTLEMENTS-DRIFT: ${before.length} mismatched row(s)`);
  for (const m of before) {
    const s = m.stored;
    console.log(
      `  rider=${String(s.rider_id).slice(0, 8)} week=${m.weekStart} stored=(d=${s.total_deliveries},e=${s.total_earnings},b=${s.total_bonus},t=${s.total_amount}) recomputed=(d=${m.recomputed.totalDeliveries},e=${m.recomputed.totalEarnings},b=${m.recomputed.totalBonus},t=${m.recomputed.totalAmount}) orders=${m.orderCount}`
    );
  }
  let fixed = 0;
  if (fix) {
    for (const m of before) {
      const s = m.stored;
      const r = m.recomputed;
      const res = await client.query(
        `UPDATE rider_settlements
         SET total_deliveries = $1, total_earnings = $2, total_bonus = $3, total_amount = $4
         WHERE rider_id = $5 AND week_start = $6`,
        [r.totalDeliveries, r.totalEarnings, r.totalBonus, r.totalAmount, s.rider_id, m.weekStart]
      );
      fixed += res.rowCount ?? 0;
    }
    console.log(`SETTLEMENTS-FIXED: ${fixed} settlement row(s) backfilled to recomputed values`);
    const after = await findMismatches(client);
    console.log(`SETTLEMENTS-AFTER: ${after.length} mismatch(es)`);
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

module.exports = { recomputeSettlement, findMismatches, run };
