interface LatLng {
  lat: number | null;
  lng: number | null;
}

export function buildGoogleMapsDirUrl(destination: LatLng, waypoints: LatLng[] = []): string {
  const coords = (p: LatLng) => `${p.lat},${p.lng}`;
  const dest = coords(destination);
  const validWaypoints = waypoints.filter((w) => w.lat != null && w.lng != null);
  const waypointsParam = validWaypoints.length > 0
    ? `&waypoints=${validWaypoints.map(coords).join('%7C')}`
    : '';
  return `https://www.google.com/maps/dir/?api=1&destination=${dest}${waypointsParam}&travelmode=driving`;
}
