import { NextRequest, NextResponse } from 'next/server';
import { requireAdminApiScope } from '@/lib/adminReadRoute';
import { readRiderInfoById } from '@/lib/ownerOrderDetailsRead';
import { isValidUUID } from '@/lib/validation';
import { logger } from '@/lib/logger';

export const dynamic = 'force-dynamic';

export async function GET(
  _req: NextRequest,
  context: { params: Promise<{ riderId: string }> },
) {
  const scope = await requireAdminApiScope();
  if (!scope.ok) return scope.response;

  const { riderId } = await context.params;
  if (!isValidUUID(riderId)) {
    return NextResponse.json({ success: false, error: 'Invalid rider ID' }, { status: 400 });
  }

  try {
    const info = await readRiderInfoById(riderId);
    return NextResponse.json(
      { success: true, data: info },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (err) {
    logger.error('[GET /api/admin/riders/[riderId]] unexpected error:', err);
    return NextResponse.json({ success: false, error: 'Failed to load rider info' }, { status: 500 });
  }
}
