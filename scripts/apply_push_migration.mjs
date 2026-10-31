import pg from 'pg';
import * as dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';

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
  console.log('Connected to PostgreSQL');

  const migrationPath = path.resolve(process.cwd(), 'supabase/migrations/20261014000000_push_subscriptions.sql');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  await client.query(sql);

  const res = await client.query('select count(*) from push_subscriptions;');
  console.log('Count from push_subscriptions:', res.rows[0].count);

  const rls = await client.query("select relrowsecurity from pg_class where relname = 'push_subscriptions';");
  const policies = await client.query("select count(*) from pg_policies where tablename = 'push_subscriptions';");
  const constraints = await client.query("select conname, contype from pg_constraint where conrelid = 'push_subscriptions'::regclass;");
  console.log('RLS enabled:', rls.rows[0]?.relrowsecurity);
  console.log('Policies count:', policies.rows[0]?.count);
  console.log('Constraints:', JSON.stringify(constraints.rows));

  await client.end();
}

main().catch(err => {
  console.error('Error:', err);
  process.exit(1);
});
