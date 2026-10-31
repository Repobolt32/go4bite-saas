// BUG-064 diagnostic: proves the write->read pipeline on the deployed backend.
// Mints a 15-min rider JWT locally and streams a small circle around the
// restaurant so the customer tracker visibly moves. Run ONLY on demand:
//   node scripts/drive_rider_location.mjs "<riderUUID>" [--url https://go4bite.vercel.app] [--steps 20]
// The server .env supplies JWT_SECRET. Token printed once and discarded.
import { SignJWT } from 'jose';
import fs from 'node:fs';

const [riderId, ...rest] = process.argv.slice(2);
const flagArg = (n, d) => (rest.includes(n) ? rest[rest.indexOf(n) + 1] : d);
const baseURL = flagArg('--url', 'https://go4bite.vercel.app');
const steps = Number(flagArg('--steps', '20'));
if (!riderId) {
  console.error('usage: node scripts/drive_rider_location.mjs <riderUUID>');
  process.exit(1);
}

function parseEnvFile(filename) {
  try {
    const p = new URL(`../${filename}`, import.meta.url);
    if (!fs.existsSync(p)) return {};
    return Object.fromEntries(
      fs
        .readFileSync(p, 'utf8')
        .split(/\r?\n/)
        .filter((l) => l.includes('='))
        .map((l) => {
          const i = l.indexOf('=');
          return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')];
        })
        .filter(([_, v]) => v && v.length > 0)
    );
  } catch {
    return {};
  }
}

const env = { ...parseEnvFile('vercel-prod.env'), ...parseEnvFile('.env') };
const secret = new TextEncoder().encode(env.JWT_SECRET);
if (!env.JWT_SECRET) {
  console.error('JWT_SECRET not found in .env');
  process.exit(1);
}

let baseLat = Number(flagArg('--lat', env.NEXT_PUBLIC_RESTO_LAT));
let baseLng = Number(flagArg('--lng', env.NEXT_PUBLIC_RESTO_LNG));

if (!Number.isFinite(baseLat) || !Number.isFinite(baseLng)) {
  const sbUrl = env.NEXT_PUBLIC_SUPABASE_URL;
  const sbKey = env.SUPABASE_SERVICE_ROLE_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (sbUrl && sbKey) {
    try {
      const res = await fetch(`${sbUrl}/rest/v1/app_settings?select=resto_lat,resto_lng&limit=1`, {
        headers: { apikey: sbKey, authorization: `Bearer ${sbKey}` },
      });
      const data = await res.json();
      if (data?.[0]?.resto_lat && data?.[0]?.resto_lng) {
        baseLat = Number(data[0].resto_lat);
        baseLng = Number(data[0].resto_lng);
      }
    } catch {
      // fallback
    }
  }
}

if (!Number.isFinite(baseLat) || !Number.isFinite(baseLng)) {
  baseLat = 24.79747;
  baseLng = 85.01003;
}

const token = await new SignJWT({ id: riderId, token_version: 0 })
  .setProtectedHeader({ alg: 'HS256' })
  .setIssuedAt()
  .setExpirationTime('15m')
  .sign(secret);

let ok = 0,
  fail = 0;
for (let i = 0; i <= steps; i++) {
  const a = (i / steps) * 2 * Math.PI,
    r = 0.001; // ~110m circle
  const lat = baseLat + r * Math.cos(a),
    lng = baseLng + r * Math.sin(a);
  const res = await fetch(`${baseURL}/api/rider/location`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ lat, lng }),
  });
  if (res.ok) ok++;
  else fail++;
  console.log(`${new Date().toISOString()} step ${i}: {${lat.toFixed(5)}, ${lng.toFixed(5)}} -> ${res.status}`);
  if (i < steps) await new Promise((s) => setTimeout(s, 10000));
}
console.log(`DONE ok=${ok} fail=${fail}`);
