/**
 * #214: customer-unavailable shared constants, types and refusal copy.
 *
 * Single authority is the evolved order_unreachable_reports case record plus
 * the order_unreachable_call_attempts ledger. No parallel case table.
 */

export const CUSTOMER_UNAVAILABLE_WAIT_MINUTES = 7;
export const CUSTOMER_UNAVAILABLE_WAIT_MS = CUSTOMER_UNAVAILABLE_WAIT_MINUTES * 60_000;
export const CUSTOMER_ARRIVAL_TOLERANCE_KM = 0.2;
export const CUSTOMER_ARRIVAL_LOCATION_MAX_AGE_MS = 60_000;
export const CUSTOMER_UNAVAILABLE_EVIDENCE_BUCKET = 'customer-unavailable-evidence';
export const CUSTOMER_UNAVAILABLE_EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;
export const CUSTOMER_UNAVAILABLE_EVIDENCE_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/avif',
] as const;
export const CUSTOMER_UNAVAILABLE_EVIDENCE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'avif'];
export const CUSTOMER_UNAVAILABLE_ALERT_EVENT = 'customer_unavailable_alert';
export const CUSTOMER_UNAVAILABLE_SOURCE = 'customer_unreachable';
export const CUSTOMER_UNAVAILABLE_RETENTION_DAYS = 7;

export type CustomerUnavailableAlertState = 'sent' | 'queued' | 'not_sent';

export interface CustomerUnavailableCaseSummary {
  id: string;
  status: string;
  outcome: string | null;
  wait_started_at: string;
  wait_expires_at: string;
  declared_at: string | null;
  resolved_at: string | null;
  alert_status: string | null;
  alert_state: CustomerUnavailableAlertState;
  alert_error: string | null;
  evidence_available: boolean;
  evidence_purged: boolean;
  dispute_status: string;
}

export interface CustomerUnavailableAttemptInfo {
  sequence: number;
  attempted_at: string;
}

export interface CustomerUnavailableAlertInfo {
  status: string | null;
  attempts: number;
  sent_at: string | null;
  provider_message_id: string | null;
  last_error: string | null;
  state: CustomerUnavailableAlertState;
}

export interface CustomerUnavailableCaseView {
  orderId: string;
  caseId: string;
  status: string;
  outcome: string | null;
  waitStartedAt: string;
  waitExpiresAt: string;
  declaredAt: string | null;
  resolvedAt: string | null;
  disputeStatus: string;
  disputeOpenedAt: string | null;
  disputeClosedAt: string | null;
  attempts: CustomerUnavailableAttemptInfo[];
  alert: CustomerUnavailableAlertInfo;
  evidence?: CustomerUnavailableEvidenceInfo;
}

export interface CustomerUnavailableTrackerSummary {
  status: 'active' | 'declared' | 'resolved';
  outcome: string | null;
  waitActive: boolean;
  waitStartedAt: string | null;
  waitExpiresAt: string | null;
  alertState: CustomerUnavailableAlertState;
}

/** Storage path includes the tenant prefix so evidence is tenant-isolated. */
export function evidenceObjectPath(
  tenantId: string,
  orderId: string,
  caseId: string,
  ext: string,
  uploadToken?: string,
): string {
  const filename = uploadToken ? `evidence-${uploadToken}.${ext}` : `evidence.${ext}`;
  return `${tenantId}/customer-unavailable/${orderId}/${caseId}/${filename}`;
}

export function alertStateFor(status: string | null | undefined): CustomerUnavailableAlertState {
  if (status === 'sent') return 'sent';
  if (status === 'pending' || status === 'sending') return 'queued';
  return 'not_sent';
}

export function customerUnavailableRefusalMessage(reason: string | null | undefined): string {
  switch (reason) {
    case 'not_found':
      return 'Order not found';
    case 'not_assigned':
      return 'Not your order';
    case 'not_out_for_delivery':
      return 'This action is only available for an out-for-delivery order';
    case 'order_not_active':
      return 'Order is no longer active';
    case 'pickup_unverified':
      return 'Pickup must be verified first';
    case 'stale_location':
      return 'Location is stale — wait for a fresh GPS fix and try again';
    case 'location_unavailable':
      return 'Location unavailable — enable GPS and try again';
    case 'outside_tolerance':
      return 'You are not at the customer location yet';
    case 'arrival_required':
      return 'Record arrival before starting the wait';
    case 'attempt_required':
      return 'Record at least one call attempt first';
    case 'tag_required':
      return 'Record at least one call attempt first';
    case 'no_case':
      return 'Start the customer-unavailable wait first';
    case 'case_not_active':
      return 'This customer-unavailable case is already closed';
    case 'refused_case_active':
      return 'A refused report is already open for this order';
    case 'wait_not_elapsed':
      return 'The 7-minute wait has not elapsed yet';
    case 'attempts_required':
      return 'Record at least two call attempts before declaring';
    case 'evidence_required':
      return 'Upload the call-history screenshot before declaring';
    case 'stop_1_active':
      return 'Batch: complete stop 1 first';
    case 'batch_conflict':
      return 'Could not verify batch order. Please try again.';
    case 'invalid_type':
      return 'Invalid image type';
    case 'invalid_size':
      return 'Image too large';
    case 'invalid_path':
      return 'Invalid evidence path';
    case 'dispute_not_open':
      return 'No open dispute to close';
    default:
      return 'Customer-unavailable action could not be completed';
  }
}

export interface CustomerUnavailableCaseRow {
  report_id?: string | null;
  status?: string | null;
  outcome?: string | null;
  wait_started_at?: string | null;
  wait_expires_at?: string | null;
  declared_at?: string | null;
  resolved_at?: string | null;
  alert_status?: string | null;
  alert_sent_at?: string | null;
  alert_error?: string | null;
  evidence_uploaded_at?: string | null;
  evidence_purged_at?: string | null;
  dispute_status?: string | null;
  attempt_count?: number | string | null;
  last_attempt_at?: string | null;
}

/** Maps the tenant-scoped case RPC row to the rider/tracker payload shape. */
export function toCustomerUnavailableCaseSummary(
  row: CustomerUnavailableCaseRow | null | undefined,
): CustomerUnavailableCaseSummary | null {
  if (!row?.report_id || !row.wait_started_at || !row.wait_expires_at) return null;
  return {
    id: row.report_id,
    status: row.status ?? 'active',
    outcome: row.outcome ?? null,
    wait_started_at: row.wait_started_at,
    wait_expires_at: row.wait_expires_at,
    declared_at: row.declared_at ?? null,
    resolved_at: row.resolved_at ?? null,
    alert_status: row.alert_status ?? null,
    alert_state: alertStateFor(row.alert_status),
    alert_error: row.alert_error ?? null,
    evidence_available: Boolean(row.evidence_uploaded_at) && !row.evidence_purged_at,
    evidence_purged: Boolean(row.evidence_purged_at),
    dispute_status: row.dispute_status ?? 'none',
  };
}

export function toTrackerSummary(
  row: CustomerUnavailableCaseRow | null | undefined,
  serverNow: string,
): CustomerUnavailableTrackerSummary | null {
  const summary = toCustomerUnavailableCaseSummary(row);
  if (!summary) return null;
  const status = (summary.status === 'active' ||
  summary.status === 'declared' ||
  summary.status === 'resolved'
    ? summary.status
    : summary.status === 'open'
      ? 'active'
      : 'resolved') as CustomerUnavailableTrackerSummary['status'];
  const expiresMs = Date.parse(summary.wait_expires_at);
  const nowMs = Date.parse(serverNow);
  const waitActive =
    status === 'active' && Number.isFinite(expiresMs) && Number.isFinite(nowMs) && expiresMs > nowMs;
  return {
    status,
    outcome: summary.outcome,
    waitActive,
    waitStartedAt: summary.wait_started_at,
    waitExpiresAt: summary.wait_expires_at,
    alertState: summary.alert_state,
  };
}

export const CUSTOMER_UNAVAILABLE_EVIDENCE_SIGNED_URL_TTL_SECONDS = 60;

export interface CustomerUnavailableEvidenceInfo {
  available: boolean;
  purged: boolean;
  purged_at: string | null;
  uploaded_at: string | null;
  content_type: string | null;
  size: number | null;
  signed_url: string | null;
  signed_url_expires_in: number | null;
}

export interface CustomerUnavailableTimelineEvent {
  key: string;
  label: string;
  at: string | null;
}

export interface CustomerUnavailableFinancialOutcome {
  totalAmount: number;
  deliveryFee: number;
  refundAmount: number;
  paymentMethod: string | null;
  paymentStatus: string | null;
  refundStatus: string | null;
  refundedAmount: number | null;
  cancellationStage: number | null;
  riderEarning: number | null;
  riderBasePay: number | null;
  riderReturnPay: number | null;
  riderPeakPay: number | null;
  returnStatus: string | null;
  returnLegEarning: number | null;
  returnCreatedAt: string | null;
}

export interface CustomerUnavailableCaseReview {
  orderId: string;
  caseId: string;
  status: string;
  outcome: string | null;
  waitStartedAt: string;
  waitExpiresAt: string;
  declaredAt: string | null;
  resolvedAt: string | null;
  disputeStatus: string;
  disputeOpenedAt: string | null;
  disputeClosedAt: string | null;
  attempts: CustomerUnavailableAttemptInfo[];
  alert: CustomerUnavailableAlertInfo;
  evidence: CustomerUnavailableEvidenceInfo;
  timeline: CustomerUnavailableTimelineEvent[];
  financial: CustomerUnavailableFinancialOutcome;
}

export interface CustomerUnavailableDisputeState {
  disputeStatus: string;
  disputeOpenedAt: string | null;
  disputeClosedAt: string | null;
}

/** Tenant + order + case prefixed key prefix for private evidence objects. */
export function evidencePathPrefix(tenantId: string, orderId: string, caseId: string): string {
  return `${tenantId}/customer-unavailable/${orderId}/${caseId}/`;
}

/** True only for a well-formed evidence key belonging to this tenant/order/case. */
export function isEvidencePathInCase(
  tenantId: string,
  orderId: string,
  caseId: string,
  path: string | null | undefined,
): boolean {
  if (!path || path.includes('..')) return false;
  const prefix = evidencePathPrefix(tenantId, orderId, caseId);
  if (!path.startsWith(prefix)) return false;
  const rest = path.slice(prefix.length);
  return /^evidence(?:-[A-Za-z0-9_-]+)?\.(?:jpg|jpeg|png|webp|avif)$/i.test(rest);
}

export interface CustomerUnavailableTimelineInput {
  customerArrivalAt: string | null;
  waitStartedAt: string;
  waitExpiresAt: string;
  declaredAt: string | null;
  resolvedAt: string | null;
  outcome: string | null;
  evidenceUploadedAt: string | null;
  evidencePurgedAt: string | null;
  disputeOpenedAt: string | null;
  disputeClosedAt: string | null;
  attempts: CustomerUnavailableAttemptInfo[];
}

/** Ordered review timeline from persisted case events. */
export function buildCustomerUnavailableTimeline(
  input: CustomerUnavailableTimelineInput,
): CustomerUnavailableTimelineEvent[] {
  const events: CustomerUnavailableTimelineEvent[] = [];
  if (input.customerArrivalAt) {
    events.push({
      key: 'arrival',
      label: 'Arrived at customer location',
      at: input.customerArrivalAt,
    });
  }
  for (const attempt of input.attempts) {
    events.push({
      key: `call_attempt_${attempt.sequence}`,
      label: `Call attempt ${attempt.sequence}`,
      at: attempt.attempted_at,
    });
  }
  events.push({ key: 'wait_started', label: 'Wait started', at: input.waitStartedAt });
  events.push({ key: 'wait_expired', label: 'Wait elapsed', at: input.waitExpiresAt });
  if (input.evidenceUploadedAt) {
    events.push({
      key: 'evidence_uploaded',
      label: 'Evidence uploaded',
      at: input.evidenceUploadedAt,
    });
  }
  if (input.declaredAt) {
    events.push({
      key: 'declared',
      label: 'Declared customer unavailable',
      at: input.declaredAt,
    });
  }
  if (input.resolvedAt && input.resolvedAt !== input.declaredAt) {
    events.push({
      key: 'resolved',
      label:
        input.outcome === 'delivered'
          ? 'Order delivered — case resolved'
          : 'Order cancelled — case resolved',
      at: input.resolvedAt,
    });
  }
  if (input.evidencePurgedAt) {
    events.push({ key: 'evidence_purged', label: 'Evidence purged', at: input.evidencePurgedAt });
  }
  if (input.disputeOpenedAt) {
    events.push({ key: 'dispute_opened', label: 'Dispute opened', at: input.disputeOpenedAt });
  }
  if (input.disputeClosedAt) {
    events.push({ key: 'dispute_closed', label: 'Dispute closed', at: input.disputeClosedAt });
  }
  events.sort((a, b) => {
    const aMs = a.at ? Date.parse(a.at) : Number.POSITIVE_INFINITY;
    const bMs = b.at ? Date.parse(b.at) : Number.POSITIVE_INFINITY;
    return aMs - bMs;
  });
  return events;
}
