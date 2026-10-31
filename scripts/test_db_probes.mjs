import pg from 'pg';
import * as dotenv from 'dotenv';
dotenv.config();

const rawUrl = process.env.SUPABASE_DB_URL;
if (!rawUrl) {
  console.error('SUPABASE_DB_URL is missing in .env');
  process.exit(1);
}

const dbUrl = rawUrl.includes(':5432') ? rawUrl.replace(':5432', ':6543') : rawUrl;
const client = new pg.Client({
  connectionString: dbUrl,
  ssl: { rejectUnauthorized: false }
});

async function main() {
  await client.connect();
  console.log('--- DB PROBES ---');

  // 1. Columns exist
  const cols = await client.query(`
    SELECT column_name FROM information_schema.columns
     WHERE table_name = 'orders' AND column_name IN ('route_polyline', 'route_fetched_at');
  `);
  console.log('Columns in orders:', cols.rows);

  // 2. RPC exists with pinned search_path
  const rpc = await client.query(`
    SELECT proname, proconfig FROM pg_proc WHERE proname = 'record_rider_location';
  `);
  console.log('record_rider_location RPC:', rpc.rows);

  // 3. Anon window + publication
  const grants = await client.query(`
    SELECT grantee, privilege_type FROM information_schema.role_table_grants
     WHERE table_name = 'rider_locations' AND grantee = 'anon';
  `);
  console.log('Anon grants on rider_locations:', grants.rows);

  const pub = await client.query(`
    SELECT tablename FROM pg_publication_tables
     WHERE pubname = 'supabase_realtime' AND tablename = 'rider_locations';
  `);
  console.log('Publication table:', pub.rows);

  // 4. Purge window
  const purge = await client.query(`
    SELECT pg_get_functiondef(oid) FROM pg_proc WHERE proname = 'purge_old_rider_locations';
  `);
  console.log('Purge function contains 48 hours:', purge.rows[0]?.pg_get_functiondef?.includes('48 hours'));

  await client.end();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
