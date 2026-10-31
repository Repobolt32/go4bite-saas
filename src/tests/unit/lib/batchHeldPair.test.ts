import { describe, it, expect } from 'vitest';
import {
  findLostBatchPairs,
  isDelayBatchable,
  type BatchableOrder,
} from '@/lib/batch';

const RIDER_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const OTHER_RIDER_ID = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';

// Same-direction stops (northeast of resto)
const STOP_A = { lat: 24.8, lng: 85.02 };
const STOP_B = { lat: 24.806, lng: 85.026 };
// Opposite-direction stop (southwest of resto) — no longer gated by angle
const STOP_OPPOSITE = { lat: 24.78, lng: 85.0 };

function heldSolo(
  overrides: Partial<BatchableOrder> & { id: string },
): BatchableOrder {
  return {
    order_status: 'ready',
    rider_id: RIDER_ID,
    batch_id: null,
    lat: STOP_A.lat,
    lng: STOP_A.lng,
    distance_km: 1.5,
    rider_accepted_at: '2026-05-31T10:00:00.000Z',
    food_ready_at: null,
    ...overrides,
  };
}

describe('findLostBatchPairs (simplified rule)', () => {
  it('finds the eligible pair among one rider\'s held solos', () => {
    const pairs = findLostBatchPairs([
      heldSolo({ id: 'order-a', order_status: 'preparing', ...STOP_A }),
      heldSolo({ id: 'order-b', order_status: 'ready', ...STOP_B }),
    ]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].riderId).toBe(RIDER_ID);
    expect(pairs[0].orderA.id).toBe('order-a');
    expect(pairs[0].orderB.id).toBe('order-b');
  });

  it('returns no pairs across different riders', () => {
    const pairs = findLostBatchPairs([
      heldSolo({ id: 'order-a', ...STOP_A }),
      heldSolo({ id: 'order-b', rider_id: OTHER_RIDER_ID, ...STOP_B }),
    ]);
    expect(pairs).toEqual([]);
  });

  it('includes opposite-direction held solos (no angular gate)', () => {
    const pairs = findLostBatchPairs([
      heldSolo({ id: 'order-a', ...STOP_A }),
      heldSolo({ id: 'order-b', ...STOP_OPPOSITE }),
    ]);
    // No geometry gate in findLostBatchPairs — route check happens in ownerActions
    expect(pairs).toHaveLength(1);
    expect(pairs[0].orderA.id).toBe('order-a');
    expect(pairs[0].orderB.id).toBe('order-b');
  });

  it('rejects pairs with missing stop coordinates', () => {
    const pairs = findLostBatchPairs([
      heldSolo({ id: 'order-a', ...STOP_A }),
      heldSolo({ id: 'order-b', lat: null, lng: null }),
    ]);
    expect(pairs).toEqual([]);
  });

  it('rejects already-batched orders', () => {
    const pairs = findLostBatchPairs([
      heldSolo({ id: 'order-a', ...STOP_A }),
      heldSolo({ id: 'order-b', batch_id: 'some-batch', ...STOP_B }),
    ]);
    expect(pairs).toEqual([]);
  });

  it('rejects out_for_delivery orders', () => {
    const pairsA = findLostBatchPairs([
      heldSolo({ id: 'order-a', order_status: 'out_for_delivery', ...STOP_A }),
      heldSolo({ id: 'order-b', ...STOP_B }),
    ]);
    expect(pairsA).toEqual([]);
    const pairsB = findLostBatchPairs([
      heldSolo({ id: 'order-a', ...STOP_A }),
      heldSolo({ id: 'order-b', order_status: 'out_for_delivery', ...STOP_B }),
    ]);
    expect(pairsB).toEqual([]);
  });

  it('rejects when rider_id is null', () => {
    const pairs = findLostBatchPairs([
      heldSolo({ id: 'order-a', rider_id: null, ...STOP_A }),
      heldSolo({ id: 'order-b', ...STOP_B }),
    ]);
    expect(pairs).toEqual([]);
  });

  it('isDelayBatchable allows within buffer+promise, blocks beyond', () => {
    expect(isDelayBatchable(13, 10, 25)).toBe(true);
    expect(isDelayBatchable(21, 10, 25)).toBe(false);
    expect(isDelayBatchable(10, 5, 9)).toBe(false);
  });
});
