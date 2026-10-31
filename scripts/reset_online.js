const { Client } = require('pg');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const connectionString = process.env.SUPABASE_DB_URL;
const client = new Client({ connectionString });

async function reset() {
  try {
    await client.connect();
    console.log('Resetting delivery_enabled to true...');
    await client.query("UPDATE public.app_settings SET delivery_enabled = true WHERE id = 'global'");
    console.log('Successfully set delivery to ONLINE.');
  } catch (err) {
    console.error('Failed to reset restaurant status:', err);
  } finally {
    await client.end();
  }
}

reset();
