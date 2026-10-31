import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';

dotenv.config({ path: '.env' });

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
if (!url || !key) {
  console.error('Missing NEXT_PUBLIC_SUPABASE_URL / service role key in .env');
  process.exit(1);
}
const sb = createClient(url, key);

const POLL_MS = 3000;
const BACKFILL_MIN = 120;
const backfillIso = new Date(Date.now() - BACKFILL_MIN * 60000).toISOString();

const ts = (d = new Date()) => d.toISOString().slice(11, 19);
const log = (...a) => console.log(`[${ts()}]`, ...a);

// ---------------- geo helpers (ported from src/lib/batch.ts + src/lib/polyline.ts) ----------------
const R_EARTH = 6371;
function haversineKm(a, b) {
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(s));
}

function decodePolyline(encoded) {
  const points = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  while (index < encoded.length) {
    let shift = 0;
    let result = 0;
    let byte;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lat += result & 1 ? ~(result >> 1) : result >> 1;
    shift = 0;
    result = 0;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20);
    lng += result & 1 ? ~(result >> 1) : result >> 1;
    points.push({ lat: lat / 1e5, lng: lng / 1e5 });
  }
  return points;
}

const KM_PER_DEG_LAT = 111.32;
function projectOnSegment(from, a, b) {
  const lngScale = KM_PER_DEG_LAT * Math.cos((((a.lat + b.lat) / 2) * Math.PI) / 180);
  const ax = a.lng * lngScale;
  const ay = a.lat * KM_PER_DEG_LAT;
  const bx = b.lng * lngScale;
  const by = b.lat * KM_PER_DEG_LAT;
  const px = from.lng * lngScale;
  const py = from.lat * KM_PER_DEG_LAT;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}
function remainingRouteKm(points, from) {
  if (points.length < 2) return 0;
  let best = Infinity;
  let bestIndex = 0;
  let bestPoint = points[0];
  for (let i = 0; i < points.length - 1; i++) {
    const proj = projectOnSegment(from, points[i], points[i + 1]);
    const d = haversineKm(from, proj);
    if (d < best) {
      best = d;
      bestIndex = i;
      bestPoint = proj;
    }
  }
  let remaining = haversineKm(bestPoint, points[bestIndex + 1]);
  for (let i = bestIndex + 1; i < points.length - 1; i++) {
    remaining += haversineKm(points[i], points[i + 1]);
  }
  return remaining;
}
function remainingEtaMinutes(points, from, avgSpeedKmh) {
  const km = remainingRouteKm(points, from);
  const speed = avgSpeedKmh > 0 ? avgSpeedKmh : 22;
  return Math.max(1, Math.ceil((km / speed) * 60));
}

// ---------------- state ----------------
const ordersSeen = new Map(); // id -> snapshot
let activeOrders = []; // {id8, rider_id, eta, points, avgSpeedKmh}
const riderFixes = new Map(); // rider_id -> { last: {t, lat, lng}, intervalsMs: [], counts }
const fixesSeen = new Set();
let lastPollLog = 0;

async function dbNow() {
  const { data, error } = await sb.rpc('db_now');
  if (error) return new Date();
  return new Date(data);
}

function parseFixTs(order, fixes) {
  return order.last_location_timestamp;
}

function fmt(n, d = 3) {
  return n === null || n === undefined ? 'null' : Number(n).toFixed(d);
}

function snapshotOrder(o) {
  return JSON.stringify({
    s: o.order_status,
    r: o.rider_id,
    eta: o.eta_minutes,
    lat: o.latest_lat,
    lng: o.latest_lng,
    ts: o.last_location_timestamp,
  });
}

function diffOrder(prev, cur, riderFix) {
  const id8 = cur.id.slice(0, 8);
  if (!prev) {
    log(
      `NEW ORDER ${id8} (${cur.friendly_id}) status=${cur.order_status} eta=${cur.eta_minutes}min dist=${cur.distance_km}km dur=${cur.duration_seconds}s route=${cur.route_polyline ? decodePolyline(cur.route_polyline).length + 'pts' : 'NULL'} rider=${cur.rider_id ? cur.rider_id.slice(0, 8) : 'none'}`,
    );
    return;
  }
  const p = JSON.parse(prev);
  if (p.s !== cur.order_status) log(`ORDER ${id8} STATUS ${p.s} -> ${cur.order_status}`);
  if (p.r !== cur.rider_id) log(`ORDER ${id8} RIDER ASSIGNED ${cur.rider_id ? cur.rider_id.slice(0, 8) : 'none'}`);
  if (p.eta !== cur.eta_minutes) log(`ORDER ${id8} eta_minutes ${p.eta} -> ${cur.eta_minutes}`);
  if (cur.order_status === 'out_for_delivery' && (p.lat !== cur.latest_lat || p.lng !== cur.latest_lng)) {
    const lag = cur.last_location_timestamp
      ? `${((Date.now() - new Date(cur.last_location_timestamp).getTime()) / 1000).toFixed(1)}s ago`
      : 'no-ts';
    log(
      `ORDER ${id8} latest_lat/lng ${fmt(cur.latest_lat)},${fmt(cur.lng)} (order ts ${lag}) eta=${cur.eta_minutes} eta_updated=${cur.eta_last_updated ? ts(new Date(cur.eta_last_updated)) : 'null'}`,
    );
  }
}

async function pollOrders() {
  const { data, error } = await sb
    .from('orders')
    .select(
      'id, friendly_id, order_status, rider_id, rider_phone, eta_minutes, distance_km, duration_seconds, latest_lat, latest_lng, last_location_timestamp, eta_last_updated, route_polyline, created_at, updated_at',
    )
    .or(`created_at.gte.${backfillIso},order_status.eq.out_for_delivery`)
    .order('created_at', { ascending: false })
    .limit(15);
  if (error) {
    log('orders poll error:', error.message);
    return;
  }
  activeOrders = data
    .filter((o) => o.order_status === 'out_for_delivery' && o.route_polyline && o.rider_id)
    .map((o) => ({
      id8: o.id.slice(0, 8),
      rider_id: o.rider_id,
      eta: o.eta_minutes,
      points: decodePolyline(o.route_polyline),
      avgSpeedKmh:
        o.distance_km && o.duration_seconds && o.duration_seconds > 0
          ? o.distance_km / (o.duration_seconds / 3600)
          : 22,
    }));
  for (const o of data) {
    const prev = ordersSeen.get(o.id);
    const snap = snapshotOrder(o);
    const riderFix = null;
    if (!prev || prev !== snap) {
      // first time seen during backfill: summarize, don't spam events
      if (!prev) {
        log(
          `ORDER ${o.id} [${o.order_status}] ${o.friendly_id} created=${ts(new Date(o.created_at))} eta=${o.eta_minutes} dist=${o.distance_km}km rider=${o.rider_id ? o.rider_id.slice(0, 8) : 'none'} route=${o.route_polyline ? decodePolyline(o.route_polyline).length + 'pts' : 'NULL'} latest=${fmt(o.latest_lat)},${fmt(o.latest_lng)} @${o.last_location_timestamp ? ts(new Date(o.last_location_timestamp)) : 'never'}`,
        );
      } else {
        diffOrder(prev, o, riderFix);
      }
      ordersSeen.set(o.id, snap);
    }
  }
}

async function pollFixes() {
  const { data, error } = await sb
    .from('rider_locations')
    .select('id, rider_id, lat, lng, created_at')
    .gte('created_at', backfillIso)
    .order('created_at', { ascending: true })
    .limit(2000);
  if (error) {
    log('rider_locations poll error:', error.message);
    return;
  }
  for (const f of data) {
    if (fixesSeen.has(f.id)) continue;
    fixesSeen.add(f.id);
    const st = riderFixes.get(f.rider_id) || { last: null, intervalsMs: [], movedM: [], count: 0 };
    let extra = '';
    if (st.last) {
      const dtMs = new Date(f.created_at).getTime() - new Date(st.last.t).getTime();
      const dm = haversineKm({ lat: st.last.lat, lng: st.last.lng }, { lat: f.lat, lng: f.lng }) * 1000;
      st.intervalsMs.push(dtMs);
      st.movedM.push(dm);
      extra = `(+${(dtMs / 1000).toFixed(1)}s, +${dm.toFixed(0)}m)`;
    }
    st.last = { t: f.created_at, lat: f.lat, lng: f.lng };
    st.count += 1;
    riderFixes.set(f.rider_id, st);
    let etaCheck = '';
    for (const ao of activeOrders.filter((o) => o.rider_id === f.rider_id)) {
      const km = remainingRouteKm(ao.points, { lat: f.lat, lng: f.lng });
      const want = remainingEtaMinutes(ao.points, { lat: f.lat, lng: f.lng }, ao.avgSpeedKmh);
      etaCheck += ` | order ${ao.id8} remaining=${km.toFixed(2)}km speed=${ao.avgSpeedKmh.toFixed(1)}km/h wantEta=${want} dbEta=${ao.eta}`;
    }
    log(`FIX rider=${f.rider_id.slice(0, 8)} ${f.lat.toFixed(6)},${f.lng.toFixed(6)} @${ts(new Date(f.created_at))} ${extra}${etaCheck}`);
  }
}

async function pollRiders() {
  const riderIds = [...riderFixes.keys()];
  if (!riderIds.length) return;
  const { data, error } = await sb
    .from('riders')
    .select('id, name, is_online, current_location, location_updated_at')
    .in('id', riderIds.slice(0, 20));
  if (error) {
    log('riders poll error:', error.message);
    return;
  }
  for (const r of data) {
    const lastFix = riderFixes.get(r.id)?.last;
    const cur = r.current_location;
    const freshAgeS = r.location_updated_at
      ? ((Date.now() - new Date(r.location_updated_at).getTime()) / 1000).toFixed(1)
      : 'null';
    if (lastFix) {
      const d = cur && typeof cur.lat === 'number' ? haversineKm(cur, lastFix) * 1000 : null;
      log(
        `RIDER ${r.id.slice(0, 8)} ${r.name ?? ''} online=${r.is_online} current=(${cur ? fmt(cur.lat, 5) + ',' + fmt(cur.lng, 5) : 'null'}) updated ${freshAgeS}s ago | last fix Δ=${d === null ? 'n/a' : d.toFixed(1) + 'm'}`,
      );
    }
  }
}

function summarize() {
  const rows = [];
  for (const o of ordersSeen.entries()) {
    const snap = JSON.parse(o[1]);
    if (snap.s === 'out_for_delivery' || snap.s === 'completed' || snap.s === 'delivered') {
      rows.push(`order ${o[0].slice(0, 8)} [${snap.s}] eta=${snap.eta}`);
    }
  }
  for (const [rid, st] of riderFixes) {
    const iv = st.intervalsMs;
    const mv = st.movedM;
    const avg = iv.length ? (iv.reduce((a, b) => a + b, 0) / iv.length / 1000).toFixed(1) : '-';
    const minI = iv.length ? (Math.min(...iv) / 1000).toFixed(1) : '-';
    const maxI = iv.length ? (Math.max(...iv) / 1000).toFixed(1) : '-';
    const minM = mv.length ? Math.min(...mv).toFixed(0) : '-';
    const maxM = mv.length ? Math.max(...mv).toFixed(0) : '-';
    const age = st.last ? ((Date.now() - new Date(st.last.t).getTime()) / 1000).toFixed(0) : '-';
    rows.push(
      `rider ${rid.slice(0, 8)}: ${st.count} fixes | gap avg=${avg}s min=${minI} max=${maxI} | move min=${minM}m max=${maxM}m | last fix ${age}s ago`,
    );
  }
  log(`SUMMARY ${rows.length ? rows.join(' || ') : 'no active data'}`);
}

async function main() {
  log(`Live trip watcher started. backfill=${BACKFILL_MIN}min. Polling every ${POLL_MS}ms.`);
  await pollOrders();
  await pollFixes();
  await pollRiders();
  log('--- watching for events ---');
  setInterval(async () => {
    try {
      await pollOrders();
      await pollFixes();
      await pollRiders();
      lastPollLog += 1;
      if (lastPollLog % 5 === 0) summarize();
    } catch (e) {
      log('poll exception:', e.message);
    }
  }, POLL_MS);
}

main();
