import { NextRequest, NextResponse } from 'next/server';
import { requireRiderMembership } from '@/lib/auth';
import { isValidUUID } from '@/lib/validation';
import { withTimeout } from '@/lib/withTimeout';
import { logger } from '@/lib/logger';
import { RIDER_DB_TIMEOUT_MS } from '@/lib/riderDashboardRead';

export const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

export type RiderGetAuthResult =
  | { ok: true; riderId: string; tenantId: string }
  | { ok: false; response: NextResponse };

/**
 * Shared Bearer-token + optional `riderId` auth gate for abortable rider GET
 * routes. Uses `requireRiderMembership` so every tenant data read is bound to
 * the rider's active membership, matching `/api/rider/dashboard`.
 * Fails closed with `401 authExpired: true` on missing/invalid/mismatched auth
 * or `503` (authExpired: false) on transient failure/timeout.
 */
export async function authenticateRiderGetRequest(
  req: NextRequest,
  routeLabel: string,
  unavailableError: string,
): Promise<RiderGetAuthResult> {
  const authHeader = req.headers.get('authorization') || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, authExpired: true, error: 'Unauthorized' },
        { status: 401, headers: NO_STORE_HEADERS },
      ),
    };
  }

  const riderIdParam = req.nextUrl.searchParams.get('riderId');
  if (riderIdParam !== null && !isValidUUID(riderIdParam)) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, authExpired: true, error: 'Unauthorized' },
        { status: 401, headers: NO_STORE_HEADERS },
      ),
    };
  }

  let gate: Awaited<ReturnType<typeof requireRiderMembership>>;
  try {
    gate = await withTimeout(
      requireRiderMembership(token),
      RIDER_DB_TIMEOUT_MS,
      'rider membership verify',
    );
  } catch (err) {
    logger.error(`[${routeLabel}] membership verification failed or timed out:`, err);
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, authExpired: false, error: unavailableError },
        { status: 503, headers: NO_STORE_HEADERS },
      ),
    };
  }

  if (!gate.success) {
    if (gate.unavailable) {
      return {
        ok: false,
        response: NextResponse.json(
          { success: false, authExpired: false, error: unavailableError },
          { status: 503, headers: NO_STORE_HEADERS },
        ),
      };
    }
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, authExpired: true, error: 'Unauthorized' },
        { status: 401, headers: NO_STORE_HEADERS },
      ),
    };
  }

  if (!isValidUUID(gate.session.id)) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, authExpired: true, error: 'Unauthorized' },
        { status: 401, headers: NO_STORE_HEADERS },
      ),
    };
  }

  if (riderIdParam !== null && gate.session.id !== riderIdParam) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, authExpired: true, error: 'Unauthorized' },
        { status: 401, headers: NO_STORE_HEADERS },
      ),
    };
  }

  return { ok: true, riderId: gate.session.id, tenantId: gate.tenantId };
}
