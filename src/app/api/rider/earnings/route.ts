import { NextRequest, NextResponse } from 'next/server';
import { withTimeout } from '@/lib/withTimeout';
import { logger } from '@/lib/logger';
import { RIDER_DB_TIMEOUT_MS } from '@/lib/riderDashboardRead';
import { readRiderEarningsHistory } from '@/lib/riderEarningsRead';
import { authenticateRiderGetRequest, NO_STORE_HEADERS } from '@/lib/riderGetAuth';

export const dynamic = 'force-dynamic';

/**
 * Abortable HTTP endpoint for the rider earnings tab.
 *
 * Moves earnings reads off the Next.js Server Action queue so a slow or hung
 * earnings read can be aborted client-side and never blocks rider mutations.
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateRiderGetRequest(
    req,
    'GET /api/rider/earnings',
    'Could not load earnings',
  );
  if (!auth.ok) return auth.response;

  try {
    const payload = await withTimeout(
      readRiderEarningsHistory(auth.riderId, auth.tenantId),
      RIDER_DB_TIMEOUT_MS,
      'rider earnings history',
    );
    if (!payload.success) {
      return NextResponse.json(
        { success: false, authExpired: false, error: 'Could not load earnings' },
        { status: 503, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(payload, { status: 200, headers: NO_STORE_HEADERS });
  } catch (err) {
    logger.error('[GET /api/rider/earnings] earnings read failed or timed out:', err);
    return NextResponse.json(
      { success: false, authExpired: false, error: 'Could not load earnings' },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
}
