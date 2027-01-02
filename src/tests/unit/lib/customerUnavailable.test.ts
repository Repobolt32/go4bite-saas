import { describe, it, expect } from 'vitest';
import {
  CUSTOMER_ARRIVAL_LOCATION_MAX_AGE_MS,
  CUSTOMER_ARRIVAL_TOLERANCE_KM,
  CUSTOMER_UNAVAILABLE_ALERT_EVENT,
  CUSTOMER_UNAVAILABLE_WAIT_MINUTES,
  CUSTOMER_UNAVAILABLE_WAIT_MS,
  CUSTOMER_UNAVAILABLE_EVIDENCE_SIGNED_URL_TTL_SECONDS,
  alertStateFor,
  buildCustomerUnavailableTimeline,
  customerUnavailableRefusalMessage,
  evidenceObjectPath,
  evidencePathPrefix,
  isEvidencePathInCase,
} from '@/lib/customerUnavailable';

describe('customer-unavailable shared rules', () => {
  it('uses a 7-minute wait window (was 5 minutes) and 60s/200m arrival proof', () => {
    expect(CUSTOMER_UNAVAILABLE_WAIT_MINUTES).toBe(7);
    expect(CUSTOMER_UNAVAILABLE_WAIT_MS).toBe(7 * 60_000);
    expect(CUSTOMER_ARRIVAL_TOLERANCE_KM).toBe(0.2);
    expect(CUSTOMER_ARRIVAL_LOCATION_MAX_AGE_MS).toBe(60_000);
    expect(CUSTOMER_UNAVAILABLE_ALERT_EVENT).toBe('customer_unavailable_alert');
  });

  it('maps outbox status to truthful alert states', () => {
    expect(alertStateFor('pending')).toBe('queued');
    expect(alertStateFor('sending')).toBe('queued');
    expect(alertStateFor('sent')).toBe('sent');
    expect(alertStateFor('skipped')).toBe('not_sent');
    expect(alertStateFor('failed')).toBe('not_sent');
    expect(alertStateFor(null)).toBe('not_sent');
  });

  it('prefixes evidence paths with the tenant so storage isolation is tenant-scoped', () => {
    expect(evidenceObjectPath('tenant-a', 'order-1', 'case-1', 'jpg')).toBe(
      'tenant-a/customer-unavailable/order-1/case-1/evidence.jpg',
    );
    expect(evidenceObjectPath('tenant-a', 'order-1', 'case-1', 'png', 'tok')).toBe(
      'tenant-a/customer-unavailable/order-1/case-1/evidence-tok.png',
    );
  });

  it('returns stable refusal copy for wait and arrival states', () => {
    expect(customerUnavailableRefusalMessage('arrival_required')).toMatch(/arrival/i);
    expect(customerUnavailableRefusalMessage('attempt_required')).toMatch(/call attempt/i);
    expect(customerUnavailableRefusalMessage('wait_not_elapsed')).toMatch(/7-minute/i);
    expect(customerUnavailableRefusalMessage('outside_tolerance')).toMatch(/not at the customer/i);
    expect(customerUnavailableRefusalMessage('unknown')).toMatch(/could not be completed/i);
  });

  it('accepts only well-formed evidence paths inside the tenant/order/case prefix', () => {
    const prefix = evidencePathPrefix('tenant-a', 'order-1', 'case-1');
    expect(prefix).toBe('tenant-a/customer-unavailable/order-1/case-1/');
    expect(
      isEvidencePathInCase(
        'tenant-a',
        'order-1',
        'case-1',
        'tenant-a/customer-unavailable/order-1/case-1/evidence-abc-123.png',
      ),
    ).toBe(true);
    expect(
      isEvidencePathInCase(
        'tenant-a',
        'order-1',
        'case-1',
        'tenant-a/customer-unavailable/order-1/case-1/evidence.jpg',
      ),
    ).toBe(true);
    expect(
      isEvidencePathInCase(
        'tenant-a',
        'order-1',
        'case-1',
        'tenant-b/customer-unavailable/order-1/case-1/evidence.jpg',
      ),
    ).toBe(false);
    expect(
      isEvidencePathInCase(
        'tenant-a',
        'order-1',
        'case-1',
        'tenant-a/customer-unavailable/order-1/case-1/../other/evidence.jpg',
      ),
    ).toBe(false);
    expect(
      isEvidencePathInCase(
        'tenant-a',
        'order-1',
        'case-1',
        'tenant-a/customer-unavailable/order-1/case-1/nested/evidence.jpg',
      ),
    ).toBe(false);
    expect(
      isEvidencePathInCase(
        'tenant-a',
        'order-1',
        'case-1',
        'tenant-a/customer-unavailable/order-1/case-1/evidence.svg',
      ),
    ).toBe(false);
    expect(isEvidencePathInCase('tenant-a', 'order-1', 'case-1', null)).toBe(false);
  });

  it('mints a 60-second evidence signed URL TTL constant', () => {
    expect(CUSTOMER_UNAVAILABLE_EVIDENCE_SIGNED_URL_TTL_SECONDS).toBe(60);
  });

  it('builds an ordered review timeline with wait boundaries, declaration and dispute events', () => {
    const timeline = buildCustomerUnavailableTimeline({
      customerArrivalAt: '2027-01-01T10:00:00.000Z',
      waitStartedAt: '2027-01-01T10:02:00.000Z',
      waitExpiresAt: '2027-01-01T10:09:00.000Z',
      declaredAt: '2027-01-01T10:10:00.000Z',
      resolvedAt: '2027-01-01T10:11:00.000Z',
      outcome: 'customer_unavailable',
      evidenceUploadedAt: '2027-01-01T10:09:30.000Z',
      evidencePurgedAt: '2027-01-08T10:11:00.000Z',
      disputeOpenedAt: '2027-01-05T09:00:00.000Z',
      disputeClosedAt: '2027-01-06T09:00:00.000Z',
      attempts: [
        { sequence: 2, attempted_at: '2027-01-01T10:01:30.000Z' },
        { sequence: 1, attempted_at: '2027-01-01T10:00:30.000Z' },
      ],
    });
    const keys = timeline.map((e) => e.key);
    expect(keys.indexOf('arrival')).toBeLessThan(keys.indexOf('call_attempt_1'));
    expect(keys.indexOf('call_attempt_1')).toBeLessThan(keys.indexOf('call_attempt_2'));
    expect(keys.indexOf('wait_started')).toBeLessThan(keys.indexOf('wait_expired'));
    expect(keys.indexOf('wait_expired')).toBeLessThan(keys.indexOf('evidence_uploaded'));
    expect(keys.indexOf('declared')).toBeLessThan(keys.indexOf('resolved'));
    expect(timeline.find((e) => e.key === 'declared')?.label).toBe(
      'Declared customer unavailable',
    );
    expect(timeline.find((e) => e.key === 'resolved')?.label).toBe(
      'Order cancelled — case resolved',
    );
    expect(keys).toContain('dispute_opened');
    expect(keys).toContain('dispute_closed');
    expect(keys).toContain('evidence_purged');
    const times = timeline.map((e) => Date.parse(e.at ?? ''));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it('uses delivered resolution wording and omits a duplicate resolved event', () => {
    const delivered = buildCustomerUnavailableTimeline({
      customerArrivalAt: null,
      waitStartedAt: '2027-01-01T10:02:00.000Z',
      waitExpiresAt: '2027-01-01T10:09:00.000Z',
      declaredAt: '2027-01-01T10:10:00.000Z',
      resolvedAt: '2027-01-01T10:12:00.000Z',
      outcome: 'delivered',
      evidenceUploadedAt: null,
      evidencePurgedAt: null,
      disputeOpenedAt: null,
      disputeClosedAt: null,
      attempts: [],
    });
    expect(delivered.find((e) => e.key === 'resolved')?.label).toBe(
      'Order delivered — case resolved',
    );
    const same = buildCustomerUnavailableTimeline({
      customerArrivalAt: null,
      waitStartedAt: '2027-01-01T10:02:00.000Z',
      waitExpiresAt: '2027-01-01T10:09:00.000Z',
      declaredAt: '2027-01-01T10:10:00.000Z',
      resolvedAt: '2027-01-01T10:10:00.000Z',
      outcome: 'customer_unavailable',
      evidenceUploadedAt: null,
      evidencePurgedAt: null,
      disputeOpenedAt: null,
      disputeClosedAt: null,
      attempts: [],
    });
    expect(same.some((e) => e.key === 'resolved')).toBe(false);
  });
});
