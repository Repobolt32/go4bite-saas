import { NextResponse } from 'next/server';
import { getCronConfigStatus } from '@/lib/cronAuth';
import { getClientIpConfigStatus } from '@/lib/clientIp';

export const dynamic = 'force-dynamic';

/**
 * VC-3.6: liveness/readiness surface. A missing CRON_SECRET degrades the
 * deployment so uptime monitors/alerts fire instead of the cron silently
 * failing authorization forever.
 * VC-6.2: an untrusted-IP deployment (off-Vercel + TRUST_PROXY unset) is
 * equally degraded — every client shares one rate-limit bucket.
 */
export async function GET() {
  const cron = getCronConfigStatus();
  const ipBuckets = getClientIpConfigStatus();
  const degraded = cron.degraded || ipBuckets.degraded;
  return NextResponse.json(
    { status: degraded ? 'degraded' : 'ok', checks: { cron, ipBuckets } },
    { status: degraded ? 503 : 200 },
  );
}
