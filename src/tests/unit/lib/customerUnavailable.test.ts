import { describe, it, expect } from 'vitest';
import {
  CUSTOMER_ARRIVAL_LOCATION_MAX_AGE_MS,
  CUSTOMER_ARRIVAL_TOLERANCE_KM,
  CUSTOMER_UNAVAILABLE_ALERT_EVENT,
  CUSTOMER_UNAVAILABLE_WAIT_MINUTES,
  CUSTOMER_UNAVAILABLE_WAIT_MS,
  alertStateFor,
  customerUnavailableRefusalMessage,
  evidenceObjectPath,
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
});
