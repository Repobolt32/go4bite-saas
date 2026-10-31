import dotenv from 'dotenv';
dotenv.config();
import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
const supabase = createClient(supabaseUrl, supabaseKey);

const apiKey = process.env.GOOGLE_MAPS_API_KEY;
const restoLat = parseFloat(process.env.NEXT_PUBLIC_RESTO_LAT);
const restoLng = parseFloat(process.env.NEXT_PUBLIC_RESTO_LNG);

async function fetchRoutePolyline(destLat, destLng) {
  const url = 'https://routes.googleapis.com/directions/v2:computeRoutes';
  const body = {
    origin: { location: { latLng: { latitude: restoLat, longitude: restoLng } } },
    destination: { location: { latLng: { latitude: destLat, longitude: destLng } } },
    travelMode: 'DRIVE',
    requestedReferenceRoutes: ['SHORTER_DISTANCE'],
  };
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline',
    },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  const routes = data.routes;
  if (!routes || routes.length === 0) return null;
  return routes[0]?.polyline?.encodedPolyline ?? null;
}

async function backfill() {
  const { data: orders, error } = await supabase
    .from('orders')
    .select('id, customer_name, order_status, lat, lng, route_polyline')
    .in('order_status', ['out_for_delivery', 'preparing', 'ready', 'confirmed'])
    .is('route_polyline', null);

  if (error) {
    console.error('Error fetching orders:', error);
    process.exit(1);
  }

  console.log(`Found ${orders.length} active orders without route_polyline.`);

  for (const o of orders) {
    if (!o.lat || !o.lng) {
      console.log(`Skipping order ${o.id} - missing lat/lng`);
      continue;
    }
    console.log(`Fetching route for order ${o.id} (${o.customer_name})...`);
    const polyline = await fetchRoutePolyline(o.lat, o.lng);
    if (polyline) {
      console.log(`Updating order ${o.id} with polyline (length ${polyline.length})...`);
      const { error: updateErr } = await supabase
        .from('orders')
        .update({
          route_polyline: polyline,
          route_fetched_at: new Date().toISOString(),
        })
        .eq('id', o.id);
      if (updateErr) {
        console.error(`Failed to update order ${o.id}:`, updateErr);
      } else {
        console.log(`Successfully updated order ${o.id}!`);
      }
    } else {
      console.warn(`No polyline returned for order ${o.id}`);
    }
  }
}

backfill();
