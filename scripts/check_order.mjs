import pg from 'pg';
import dotenv from 'dotenv';
dotenv.config();

const rawUrl = process.env.SUPABASE_DB_URL;
const dbUrl = rawUrl.includes(':6543') ? rawUrl : rawUrl.replace(':5432', ':6543');
const client = new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });

async function run() {
  await client.connect();
  const orderRes = await client.query("SELECT id, order_status, rider_id FROM public.orders WHERE id = 'ce829371-28e3-4095-be54-7cbd25aa3ce7'");
  console.log('ORDER:', orderRes.rows[0]);
  const riderId = orderRes.rows[0]?.rider_id;
  if (riderId) {
    const locRes = await client.query("SELECT created_at FROM public.rider_locations WHERE rider_id = $1 ORDER BY created_at DESC LIMIT 1", [riderId]);
    console.log('LATEST_LOC:', locRes.rows[0]);
  }
  await client.end();
}

run().catch(console.error);
