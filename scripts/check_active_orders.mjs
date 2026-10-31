import pg from 'pg';
import * as dotenv from 'dotenv';
dotenv.config();

const rawUrl = process.env.SUPABASE_DB_URL;
const dbUrl = rawUrl.includes(':5432') ? rawUrl.replace(':5432', ':6543') : rawUrl;
const client = new pg.Client({
  connectionString: dbUrl,
  ssl: { rejectUnauthorized: false }
});

async function main() {
  await client.connect();
  const res = await client.query(`
    SELECT id, friendly_id, customer_name, customer_phone, order_status, created_at, 
           route_polyline IS NOT NULL as has_route, route_fetched_at, 
           rider_id, lat, lng, delivery_address, total_amount, accepted_at, rider_started_at
    FROM orders 
    WHERE order_status NOT IN ('delivered', 'cancelled')
    ORDER BY created_at DESC;
  `);
  console.log('ACTIVE ORDERS COUNT:', res.rows.length);
  for (const o of res.rows) {
    console.log({
      id: o.id,
      customer_name: o.customer_name,
      order_status: o.order_status,
      created_at: o.created_at,
      has_route: o.has_route,
      route_fetched_at: o.route_fetched_at,
      rider_id: o.rider_id,
      lat: o.lat,
      lng: o.lng
    });
  }

  // Also check rider status for assigned riders
  const riderIds = res.rows.map(r => r.rider_id).filter(Boolean);
  if (riderIds.length > 0) {
    const riders = await client.query(`SELECT id, name, is_active, is_online, current_location, location_updated_at FROM riders WHERE id = ANY($1)`, [riderIds]);
    console.log('ASSIGNED RIDERS:', riders.rows);
  }

  await client.end();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
