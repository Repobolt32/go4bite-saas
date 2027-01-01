import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import {
  CUSTOMER_UNAVAILABLE_EVIDENCE_BUCKET,
  CUSTOMER_UNAVAILABLE_EVIDENCE_SIGNED_URL_TTL_SECONDS,
  isEvidencePathInCase,
} from '@/lib/customerUnavailable';

export interface SignedEvidenceUrl {
  url: string;
  expiresIn: number;
}

/**
 * Mints a short-lived signed URL for a tenant/case-scoped evidence object.
 *
 * Callers MUST have already authorised the requester (same-tenant owner or the
 * case's own rider). The path is validated against the tenant/order/case
 * prefix before touching Storage so a tampered DB reference cannot sign an
 * object belonging to another tenant.
 */
export async function mintCustomerUnavailableEvidenceSignedUrl(
  tenantId: string,
  orderId: string,
  caseId: string,
  objectPath: string | null | undefined,
  storage: Pick<typeof supabaseAdmin.storage, 'from'> = supabaseAdmin.storage,
): Promise<SignedEvidenceUrl | null> {
  if (!isEvidencePathInCase(tenantId, orderId, caseId, objectPath)) return null;
  try {
    const { data, error } = await storage
      .from(CUSTOMER_UNAVAILABLE_EVIDENCE_BUCKET)
      .createSignedUrl(objectPath as string, CUSTOMER_UNAVAILABLE_EVIDENCE_SIGNED_URL_TTL_SECONDS);
    if (error || !data?.signedUrl) {
      logger.warn('[customerUnavailableEvidence] signed URL failed:', error);
      return null;
    }
    return { url: data.signedUrl, expiresIn: CUSTOMER_UNAVAILABLE_EVIDENCE_SIGNED_URL_TTL_SECONDS };
  } catch (err) {
    logger.warn('[customerUnavailableEvidence] signed URL threw:', err);
    return null;
  }
}
