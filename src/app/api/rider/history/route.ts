import { NextRequest, NextResponse } from 'next/server';
import { withTimeout } from '@/lib/withTimeout';
import { logger } from '@/lib/logger';
import { RIDER_DB_TIMEOUT_MS } from '@/lib/riderDashboardRead';
import { readRider24HHistory } from '@/lib/riderHistoryRead';
import { authenticateRiderGetRequest, NO_STORE_HEADERS } from '@/lib/riderGetAuth';

export const dynamic = 'force-dynamic';

/**
 * Abortable HTTP endpoint for the rider 24h trip history tab.
 *
 * Moves history reads off the Next.js Server Action queue so a slow or hung
 * history read can be aborted client-side and never blocks rider mutations.
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateRiderGetRequest(
    req,
    'GET /api/rider/history',
    'History temporarily unavailable',
  );
  if (!auth.ok) return auth.response;

  try {
    const data = await withTimeout(
      readRider24HHistory(auth.riderId, auth.tenantId),
      RIDER_DB_TIMEOUT_MS,
      'rider 24h history',
    );
    return NextResponse.json({ success: true, data }, { status: 200, headers: NO_STORE_HEADERS });
  } catch (err) {
    logger.error('[GET /api/rider/history] history read failed or timed out:', err);
    return NextResponse.json(
      { success: false, authExpired: false, error: 'History temporarily unavailable' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
}
