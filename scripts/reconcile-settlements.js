// HUNT-003 / S2-09: repeatable historical-settlement reconciliation.
//
// Recompute logic mirrors src/lib/riderPayout.ts (computeSettlementBreakdown):
//   + Σ rider_earning over delivered, non-deleted orders in the IST week window
//   + Σ rider_earning over stage-3 and owner-UTF stage-2 cancellations
//   − Σ capped return penalties (a return leg is never paid)
//   totalBonus = 0 (no nightly bonus — slab payout has none).
//
// Every read and write is tenant-scoped. A legacy settlement row with a NULL
// restaurant_id is ambiguous and is skipped rather than recomputed against
// every tenant's orders.
//
// Truth side: recomputed values are truth. --fix overwrites the stored row by
// id, then re-checks to 0 mismatches. Riders' total_settled ledgers are
// re-converged afterwards with scripts/reconcile-rider-ledgers.js --fix.
//
// Usage:
//   node scripts/reconcile-settlements.js --check   # exit 1 on drift
//   node scripts/reconcile-settlements.js --fix     # backfill + re-check
//
// Reads SUPABASE_DB_URL from the environment (.env). Never prints secrets.

const DEFAULT_PAYOUT = { upTo2Km: 30, upTo3_5Km: 40, perKmRate: 12 };

function riderPayout(distanceKm, config = DEFAULT_PAYOUT) {
  if (typeof distanceKm !== 'number' || !Number.isFinite(distanceKm) || distanceKm < 0) return 0;
  if (distanceKm <= 2) return config.upTo2Km;
  if (distanceKm <= 3.5) return config.upTo3_5Km;
  return Math.ceil(config.perKmRate * distanceKm - 1e-9);
}

/** ADR-0003/0004: customer stage 0-2 pays nothing except owner UTF at stage 2. */
function isPayableCancellation(row) {
  const stage = Number(row.cancellation_stage);
  if (stage === 3) return true;
  return stage === 2 && row.utf_at != null;
}

function recomputeSettlement(orders, cancelledOrders = [], returnRows = [], payoutConfig = DEFAULT_PAYOUT) {
  let deliveredEarnings = 0;
  for (const order of orders) {
    deliveredEarnings +=
      order.rider_earning ??
      (order.distance_km != null ? riderPayout(Number(order.distance_km), payoutConfig) : 0);
  }

  const cancelledEarnings = cancelledOrders
    .filter(isPayableCancellation)
    .reduce((sum, row) => sum + (Number(row.rider_earning) || 0), 0);

  const penaltyTotal = returnRows.reduce(
    (sum, row) => sum + (Number(row.penalty_amount) || 0),
    0,
  );

  const net = deliveredEarnings + cancelledEarnings - penaltyTotal;
  return {
    totalDeliveries: orders.length,
    totalEarnings: net,
    totalBonus: 0,
    totalAmount: net,
  };
}

function istDatePart(value) {
  return new Date(new Date(value).getTime() + 5.5 * 60 * 60 * 1000).toISOString().split('T')[0];
}

async function loadSettlements(client) {
  const { rows } = await client.query(
    `SELECT id, restaurant_id, rider_id, week_start, week_end, total_deliveries, total_earnings, total_bonus, total_amount
     FROM rider_settlements ORDER BY week_start, rider_id`
  );
  return rows;
}

async function loadWeekLines(client, settlement) {
  const startIso = new Date(`${istDatePart(settlement.week_start)}T00:00:00+05:30`).toISOString();
  const endIso = new Date(`${istDatePart(settlement.week_end)}T23:59:59+05:30`).toISOString();
  const tenantId = settlement.restaurant_id;

  const delivered = await client.query(
    `SELECT rider_earning, distance_km, delivered_at FROM orders
     WHERE deleted_at IS NULL AND order_status = 'delivered'
       AND restaurant_id = $1 AND rider_id = $2
       AND delivered_at >= $3 AND delivered_at <= $4
     ORDER BY delivered_at ASC`,
    [tenantId, settlement.rider_id, startIso, endIso]
  );

  const cancelled = await client.query(
    `SELECT rider_earning, cancellation_stage, utf_at, updated_at FROM orders
     WHERE deleted_at IS NULL AND order_status = 'cancelled'
       AND restaurant_id = $1 AND rider_id = $2
       AND cancellation_stage IS NOT NULL
       AND updated_at >= $3 AND updated_at <= $4`,
    [tenantId, settlement.rider_id, startIso, endIso]
  );

  const returns = await client.query(
    `SELECT penalty_amount FROM order_returns
     WHERE restaurant_id = $1 AND rider_id = $2
       AND status IN ('returned', 'force_closed')
       AND confirmed_at >= $3 AND confirmed_at <= $4`,
    [tenantId, settlement.rider_id, startIso, endIso]
  );

  return { delivered: delivered.rows, cancelled: cancelled.rows, returns: returns.rows };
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
    if (!s.restaurant_id) {
      console.log(
        `  skip rider=${String(s.rider_id).slice(0, 8)} week=${istDatePart(s.week_start)}: legacy settlement has no restaurant_id`
      );
      continue;
    }
    const weekStart = istDatePart(s.week_start);
    const weekEnd = istDatePart(s.week_end);
    const lines = await loadWeekLines(client, s);
    const recomputed = recomputeSettlement(lines.delivered, lines.cancelled, lines.returns);
    if (!same(s, recomputed)) {
      out.push({ stored: s, weekStart, weekEnd, recomputed, orderCount: lines.delivered.length });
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
         WHERE id = $5 AND restaurant_id = $6`,
        [r.totalDeliveries, r.totalEarnings, r.totalBonus, r.totalAmount, s.id, s.restaurant_id]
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
