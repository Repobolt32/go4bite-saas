import dotenv from 'dotenv';
dotenv.config();

const apiKey = process.env.GOOGLE_MAPS_API_KEY;
console.log('Google Maps API key present:', !!apiKey, apiKey ? apiKey.slice(0, 10) + '...' : '');

const restoLat = parseFloat(process.env.NEXT_PUBLIC_RESTO_LAT);
const restoLng = parseFloat(process.env.NEXT_PUBLIC_RESTO_LNG);
console.log('Resto coords:', { restoLat, restoLng });

// Order coords from 65d543ae-e9b5-4831-9a6d-b9906d3aaa80
const orderLat = 24.7663775287466;
const orderLng = 84.9956585873779;

async function testRoute() {
  const url = 'https://routes.googleapis.com/directions/v2:computeRoutes';
  const body = {
    origin: { location: { latLng: { latitude: restoLat, longitude: restoLng } } },
    destination: { location: { latLng: { latitude: orderLat, longitude: orderLng } } },
    travelMode: 'DRIVE',
    requestedReferenceRoutes: ['SHORTER_DISTANCE'],
  };
  const fieldMask = 'routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline';

  console.log('Fetching route...');
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': fieldMask,
    },
    body: JSON.stringify(body),
  });
  console.log('Status:', res.status, res.statusText);
  const data = await res.json();
  console.log('Response:', JSON.stringify(data, null, 2));
}

testRoute();
