import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';

dotenv.config({ path: '.env' });

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY,
);

const orderId = process.argv[2];
const riderId = process.argv[3];

if (orderId) {
  const { data, error } = await sb.from('orders').select('*').eq('id', orderId).single();
  if (error) console.log('order error:', error.message);
  else {
    const omit = ['items', 'customer_address'];
    const row = Object.fromEntries(Object.entries(data).filter(([k]) => !omit.includes(k)));
    console.log('ORDER:');
    console.log(JSON.stringify(row, null, 1));
  }
}

if (riderId) {
  const { data: rider } = await sb.from('riders').select('*').eq('id', riderId).single();
  if (rider) {
    delete rider.password_hash;
    console.log('RIDER:');
    console.log(JSON.stringify(rider, null, 1));
  }
  const { data: fixes } = await sb
    .from('rider_locations')
    .select('lat, lng, created_at')
    .eq('rider_id', riderId)
    .order('created_at', { ascending: false })
    .limit(10);
  console.log(`LAST ${fixes?.length ?? 0} FIXES:`);
  for (const f of fixes ?? []) console.log(` ${f.created_at} ${f.lat},${f.lng}`);
}

const { data: now } = await sb.rpc('db_now');
console.log('DB NOW:', now);
