import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rateLimit';
import { verifyRiderToken } from '@/lib/auth';
import { verifyRiderExists } from '@/app/actions/riderActions';
import { isValidUUID, isValidLatLng } from '@/lib/validation';
import { recordRiderLocation } from '@/lib/riderLocationWrite';
import { resolveTenantBySlug } from '@/lib/tenant';
import { TENANT_HEADER } from '@/lib/tenantSlug';

export const dynamic = 'force-dynamic';

/**
 * Native location sync endpoint for the rider foreground service.
 *
 * Mirrors the auth/validation/rate-limit flow of `updateLocation` but is callable
 * over HTTP (no WebView required) so the Android foreground service can POST
 * coordinates while the app is backgrounded/screen-off.
 *
 * Auth: `Authorization: Bearer <rider JWT>`. riderId is taken from the token,
 * never from the request body.
 */
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const { lat, lng } = (body ?? {}) as { lat?: unknown; lng?: unknown };
  if (!isValidLatLng(lat, lng)) {
    return NextResponse.json({ success: false, error: 'lat and lng must be valid coordinates in [-90,90] and [-180,180]' }, { status: 400 });
  }

  const authHeader = req.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const session = await verifyRiderToken(token);
  if (!session.success || !session.session) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  const riderId = session.session.id;
  const tenantId = session.session.restaurantId;

  if (!tenantId) {
    return NextResponse.json(
      { success: false, error: 'Rider is not connected to a restaurant' },
      { status: 403 },
    );
  }

  if (!isValidUUID(riderId)) {
    return NextResponse.json({ success: false, error: 'Invalid rider ID' }, { status: 400 });
  }

  // The slug rewrite stamps the header; the claim is authoritative, so a forged
  // or stale header must never redirect the write to another tenant.
  const headerSlug = req.headers.get(TENANT_HEADER);
  if (headerSlug) {
    const headerTenant = await resolveTenantBySlug(headerSlug);
    if (!headerTenant || headerTenant.id !== tenantId) {
      return NextResponse.json({ success: false, error: 'Tenant mismatch' }, { status: 403 });
    }
  }

  const limitResult = rateLimit(`rider_location:t:${tenantId}:${riderId}`, 12);
  if (!limitResult.allowed) {
    return NextResponse.json(
      { success: false, error: 'Location updates are throttled. Max 12 updates per minute.' },
      { status: 429 },
    );
  }

  const riderCheck = await verifyRiderExists(riderId, token);
  if (!riderCheck.success) {
    return NextResponse.json({ success: false, error: riderCheck.error }, { status: 403 });
  }

  // isValidLatLng above guarantees both are finite numbers; narrow for the typed client.
  const latNum = lat as number;
  const lngNum = lng as number;

  const writeResult = await recordRiderLocation(tenantId, riderId, latNum, lngNum);
  if (!writeResult.success) {
    return NextResponse.json(
      { success: false, error: writeResult.error || 'Location write failed' },
      { status: writeResult.rejected ? 400 : 500 },
    );
  }

  return NextResponse.json({ success: true });
}

