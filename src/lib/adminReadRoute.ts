import { NextResponse } from 'next/server';
import { verifyAdminSession } from '@/lib/auth';
import { getRequestTenant } from '@/lib/requestTenant';
import { logger } from '@/lib/logger';

/**
 * Shared guard for read-only admin API routes.
 *
 * Order of checks: admin session first, then the request tenant derived only
 * from the path (proxy-set header). A slug that cannot be resolved fails closed
 * instead of borrowing the apex deployment bridge.
 */
const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' };

export async function requireAdminApiScope(): Promise<
  { ok: true; tenantId: string | null } | { ok: false; response: NextResponse }
> {
  const auth = await verifyAdminSession();
  if (!auth.success) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: 'Unauthorized' },
        { status: 401, headers: NO_STORE_HEADERS },
      ),
    };
  }

  const requestTenant = await getRequestTenant();
  if (requestTenant.kind === 'invalid') {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: 'Unknown restaurant' },
        { status: 400, headers: NO_STORE_HEADERS },
      ),
    };
  }

  return {
    ok: true,
    tenantId: requestTenant.kind === 'path' ? requestTenant.tenant.id : null,
  };
}

export async function handleAdminRead<T>(
  tag: string,
  failureMessage: string,
  reader: (scope: { tenantId: string | null }) => Promise<{
    success: boolean;
    data?: T;
    error?: string;
  }>,
): Promise<NextResponse> {
  const scope = await requireAdminApiScope();
  if (!scope.ok) return scope.response;

  try {
    const result = await reader({ tenantId: scope.tenantId });
    if (!result.success) {
      logger.error(`[${tag}] read failed:`, result.error);
      return NextResponse.json(
        { success: false, error: failureMessage },
        { status: 500, headers: NO_STORE_HEADERS },
      );
    }
    return NextResponse.json(
      { success: true, data: result.data },
      { headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    logger.error(`[${tag}] unexpected error:`, err);
    return NextResponse.json(
        { success: false, error: failureMessage },
        { status: 500, headers: NO_STORE_HEADERS },
      );
  }
}
