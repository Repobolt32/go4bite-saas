import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';
import {
  CUSTOMER_UNAVAILABLE_EVIDENCE_BUCKET,
  isEvidencePathInCase,
} from '@/lib/customerUnavailable';

export interface RetentionSummary {
  listed: number;
  purged: number;
  skipped: number;
  failed: number;
}

interface ExpiredRow {
  case_id: string;
  order_id: string;
  evidence_object_path: string | null;
}

interface PurgedRow {
  purged?: boolean;
}

function isMissingObjectError(error: unknown): boolean {
  if (!error) return false;
  const e = error as { status?: number | string; statusCode?: number | string; message?: string };
  const status = String(e.status ?? e.statusCode ?? '');
  if (status === '404') return true;
  const msg = (e.message ?? '').toLowerCase();
  return msg.includes('not found') || msg.includes('not_found') || msg.includes('does not exist');
}

/**
 * Ticket #216: delete evidence objects 7 days after resolution (or dispute
 * close), keeping case/financial rows. Eligibility and reference clearing are
 * DB-clock enforced. Tenant-enumerating and tenant-scoped: every listed row
 * must carry a tenant/order/case-prefixed key, every RPC goes through
 * tenantDb(tenant.id), and idempotent re-runs skip already-purged cases.
 *
 * Order per case: mark the DB reference purged first (guarded again in SQL
 * against an open dispute / clock reset), then remove the object; if storage
 * removal fails, restore the DB reference so the next run can retry.
 */
export async function purgeExpiredCustomerUnavailableEvidence(
  limit = 50,
): Promise<RetentionSummary> {
  const summary: RetentionSummary = { listed: 0, purged: 0, skipped: 0, failed: 0 };

  const { data: tenants, error: tenantsError } = await supabaseAdmin
    .from('restaurants')
    .select('id')
    .eq('status', 'active');
  if (tenantsError) {
    throw new Error(`customer-unavailable retention tenant read failed: ${tenantsError.message}`);
  }

  for (const tenant of (tenants ?? []) as { id: string }[]) {
    const { data: rowsRaw, error: listError } = await tenantDb(tenant.id).rpc(
      'list_expired_customer_unavailable_evidence',
      { p_limit: limit },
    );
    if (listError) {
      logger.error(
        `[customerUnavailableRetention] list RPC failed for tenant ${tenant.id}:`,
        listError,
      );
      summary.failed += 1;
      continue;
    }
    const rows = (Array.isArray(rowsRaw) ? rowsRaw : []) as ExpiredRow[];
    summary.listed += rows.length;

    for (const row of rows) {
      const caseId = row.case_id;
      const path = row.evidence_object_path;
      if (
        !caseId ||
        !row.order_id ||
        !path ||
        !isEvidencePathInCase(tenant.id, row.order_id, caseId, path)
      ) {
        logger.warn(
          `[customerUnavailableRetention] skipped case with invalid tenant/path reference: ${caseId}`,
        );
        summary.skipped += 1;
        continue;
      }

      try {
        const { data: markData, error: markError } = await tenantDb(tenant.id).rpc(
          'mark_customer_unavailable_evidence_purged',
          { p_case_id: caseId, p_expected_path: path },
        );
        if (markError) {
          logger.error(
            `[customerUnavailableRetention] mark-purged RPC failed for case ${caseId}:`,
            markError,
          );
          summary.failed += 1;
          continue;
        }
        const markRow = Array.isArray(markData)
          ? (markData[0] as PurgedRow | undefined)
          : (markData as PurgedRow | null);
        if (!markRow?.purged) {
          // Dispute opened or path changed between list and mark — leave rows.
          summary.skipped += 1;
          continue;
        }

        const { error: removeError } = await supabaseAdmin.storage
          .from(CUSTOMER_UNAVAILABLE_EVIDENCE_BUCKET)
          .remove([path]);
        if (removeError && !isMissingObjectError(removeError)) {
          logger.error(
            `[customerUnavailableRetention] storage remove failed for case ${caseId}:`,
            removeError,
          );
          const { error: restoreError } = await tenantDb(tenant.id)
            .update('order_unreachable_reports', {
              evidence_object_path: path,
              evidence_purged_at: null,
            })
            .eq('id', caseId)
            .is('evidence_object_path', null)
            .not('evidence_purged_at', 'is', null);
          if (restoreError) {
            logger.error(
              `[customerUnavailableRetention] restore DB reference failed for case ${caseId}:`,
              restoreError,
            );
          }
          summary.failed += 1;
          continue;
        }
        summary.purged += 1;
      } catch (err) {
        logger.error(`[customerUnavailableRetention] purge threw for case ${caseId}:`, err);
        summary.failed += 1;
      }
    }
  }

  return summary;
}
