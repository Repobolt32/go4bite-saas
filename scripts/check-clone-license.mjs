#!/usr/bin/env node
import dotenv from 'dotenv';
import path from 'node:path';

const root = process.cwd();
dotenv.config({ path: path.resolve(root, '.env.local') });
dotenv.config({ path: path.resolve(root, '.env') });

const licenseUrl = (process.env.NEXT_PUBLIC_LICENSE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/$/, '');
const anonKey = process.env.NEXT_PUBLIC_LICENSE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '';
const serviceKey = process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY || '';
const key = serviceKey || anonKey;
const restoId = process.env.NEXT_PUBLIC_RESTO_ID || '';

console.log('--- go4bite Clone License Verification ---');
console.log(`• License URL:   ${licenseUrl || 'NOT CONFIGURED'}`);
console.log(`• Restaurant ID: ${restoId || 'NOT CONFIGURED'}`);
console.log(`• Key:           ${serviceKey ? 'service role' : anonKey ? 'anon (public SELECT)' : 'NOT CONFIGURED'}`);

const errors = [];
const warnings = [];

function fail(msg) {
  errors.push(msg);
  console.error(`❌ ${msg}`);
}
function warn(msg) {
  warnings.push(msg);
  console.warn(`⚠️  ${msg}`);
}
function ok(msg) {
  console.log(`✅ ${msg}`);
}

async function main() {
  if (!licenseUrl || !key || !restoId) {
    fail('Missing env: NEXT_PUBLIC_LICENSE_URL / NEXT_PUBLIC_LICENSE_ANON_KEY / NEXT_PUBLIC_RESTO_ID (checked .env.local then .env).');
    return report();
  }

  const url = `${licenseUrl}/rest/v1/restaurants?restaurant_id=eq.${encodeURIComponent(restoId)}&select=*`;
  let res;
  try {
    res = await fetch(url, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
  } catch (e) {
    fail(`Central license service unreachable at ${licenseUrl} (${e.message}). Orders will fail open while this lasts — check the central project.`);
    return report();
  }

  if (!res.ok) {
    fail(`Central license query failed: HTTP ${res.status} ${res.statusText} — check the key and that the restaurants table is readable.`);
    return report();
  }

  const rows = await res.json();
  if (!Array.isArray(rows) || rows.length === 0) {
    fail(`No central license row for restaurant_id="${restoId}" (B3: silent locked blackout). Run docs/archive/clone-config.sql for this clone.`);
    return report();
  }

  const row = rows[0];
  console.log(`• Row:           active=${row.active} plan_expiry=${row.plan_expiry ?? 'NULL'} plan_id=${row.plan_id ?? 'NULL'} included_orders=${row.included_orders ?? 'NULL'} overage_rate=${row.overage_rate ?? 'NULL'} price_locked=${row.price_locked ?? 'NULL'}`);

  if (row.active !== true) {
    fail(`active=${row.active} — clone is deactivated; all ordering is blocked and only alerting fires.`);
  } else {
    ok('active is true.');
  }

  if (row.plan_expiry == null) {
    fail('plan_expiry is NULL (S6 free-forever loophole): license evaluates fail_open, unlimited ordering with no billing. Set a real date.');
  } else {
    const expiryMs = new Date(`${row.plan_expiry}T23:59:59+05:30`).getTime();
    if (Number.isNaN(expiryMs)) {
      fail(`plan_expiry="${row.plan_expiry}" is not a parseable date (S7: evaluates fail_open / free forever).`);
    } else {
      const days = Math.floor((expiryMs - Date.now()) / 86_400_000);
      if (days < 0) {
        warn(`plan_expiry=${row.plan_expiry} is ${Math.abs(days)} day(s) in the past — locked now, or grace if within 3 days.`);
      } else {
        ok(`plan_expiry=${row.plan_expiry} (${days} day(s) left).`);
      }
    }
  }

  if (!row.plan_id) {
    fail('plan_id is missing (S16 legacy clone): usage statement runs unlimited and price/plan quotas are code defaults. Run docs/central-license-plan-fields.sql on the central project.');
  } else {
    ok(`plan_id="${row.plan_id}".`);
  }

  if (row.included_orders == null) {
    warn('included_orders is NULL — legacy/unlimited until docs/central-license-plan-fields.sql is applied.');
  }

  if (row.price_locked === true && row.locked_price_inr == null) {
    warn('price_locked=true but locked_price_inr is NULL (S12) — the statement falls back to the code plan price. Add the column via docs/central-license-plan-fields.sql.');
  }

  return report();
}

function report() {
  console.log('');
  if (errors.length > 0) {
    console.error(`❌ Clone license check FAILED (${errors.length} error(s), ${warnings.length} warning(s)).`);
    process.exit(1);
  }
  if (warnings.length > 0) {
    console.log(`✅ Clone license check passed with ${warnings.length} warning(s).`);
  } else {
    console.log('✅ Clone license check passed.');
  }
}

main().catch((e) => {
  console.error('❌ Unexpected error:', e);
  process.exit(1);
});
