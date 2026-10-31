import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';

export type CronHeartbeatStatus = 'ok' | 'skipped' | 'error';

/**
 * Records the last run of an externally-scheduled cron. Heartbeat failures are
 * logged but never change the cron response: a bookkeeping error must not make
 * the scheduler retry a money operation that already ran.
 */
export async function recordCronHeartbeat(
  name: string,
  status: CronHeartbeatStatus,
  detail?: unknown,
): Promise<void> {
  const now = new Date().toISOString();
  try {
    const { error } = await supabaseAdmin.from('cron_heartbeats').upsert(
      {
        name,
        last_run_at: now,
        last_status: status,
        last_detail: detail === undefined ? null : JSON.stringify(detail).slice(0, 4000),
        updated_at: now,
      },
      { onConflict: 'name' },
    );
    if (error) logger.warn(`[cronHeartbeat] ${name} write failed:`, error);
  } catch (err) {
    logger.warn(`[cronHeartbeat] ${name} write threw:`, err);
  }
}
