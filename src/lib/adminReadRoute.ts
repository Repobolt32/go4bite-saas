import { NextResponse } from 'next/server';
import { verifyAdminSession } from '@/lib/auth';
import { resolveReadTenant } from '@/lib/requestTenant';
import { logger } from '@/lib/logger';

/**
 * Shared guard for read-only admin API routes.
 *
 * Order of checks: admin session first, then the shared fail-closed tenant
 * resolution (path tenant, else the configured deployment bridge tenant,
 * else fail closed). Neither an invalid slug nor an apex request without a
 * bridge tenant may read across tenants.
 */
export async function requireAdminApiScope(): Promise<
  { ok: true; tenantId: string } | { ok: false; response: NextResponse }
> {
  const auth = await verifyAdminSession();
  if (!auth.success) {
    return {
      ok: false,
      response: NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 }),
    };
  }

  const scope = await resolveReadTenant();
  if (!scope.ok) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: scope.error },
        { status: 400 },
      ),
    };
  }

  return { ok: true, tenantId: scope.tenantId };
}

export async function handleAdminRead<T>(
  tag: string,
  failureMessage: string,
  reader: (scope: { tenantId: string }) => Promise<{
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
      return NextResponse.json({ success: false, error: failureMessage }, { status: 500 });
    }
    return NextResponse.json(
      { success: true, data: result.data },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err) {
    logger.error(`[${tag}] unexpected error:`, err);
    return NextResponse.json({ success: false, error: failureMessage }, { status: 500 });
  }
}
