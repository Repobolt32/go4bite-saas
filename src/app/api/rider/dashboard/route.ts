import { NextRequest, NextResponse } from 'next/server';
import { readRiderDashboardData } from '@/lib/riderDashboardRead';
import { authenticateRiderGetRequest, NO_STORE_HEADERS } from '@/lib/riderGetAuth';

export const dynamic = 'force-dynamic';

/**
 * Abortable HTTP endpoint for the rider dashboard 10s poll.
 *
 * Moves polling off the Next.js Server Action queue so a slow or hung
 * dashboard refresh can be aborted client-side and never blocks rider
 * mutations (`verifyRiderPickupCode`, `startRiding`, `markOrderAsDeliveredRider`).
 *
 * Auth: Bearer token + active tenant membership (requireRiderMembership
 * verifies the token, the tenant claim, and the membership epoch).
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateRiderGetRequest(
    req,
    'GET /api/rider/dashboard',
    'Dashboard refresh temporarily unavailable',
  );
  if (!auth.ok) return auth.response;

  const payload = await readRiderDashboardData(auth.riderId);
  return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
}
