import { getClientIpConfigStatus } from '@/lib/clientIp';

/**
 * VC-6.2: fail loudly at server startup when the deployment cannot trust any
 * client IP header (off-Vercel + TRUST_PROXY unset). Health also reports it.
 */
export async function register() {
  const status = getClientIpConfigStatus();
  if (status.degraded) {
    console.error(`[startup][ALERT] ${status.reason}`);
  }
}
