import type { CancelledOrder, CancelledReturn } from '@/lib/cancelledOrdersRead';
import type { CompletedOrder } from '@/lib/completedOrdersRead';

export function makeCancelledOrder(
  overrides: Partial<CancelledOrder> = {},
): CancelledOrder {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    friendly_id: 'ORD-0001',
    order_status: 'cancelled',
    created_at: '2027-01-01T09:00:00.000Z',
    updated_at: '2027-01-01T09:05:00.000Z',
    customer_name: 'Riya',
    customer_phone: '9876543210',
    delivery_address: '12 Main Road',
    items: [],
    total_amount: 200,
    delivery_fee: 0,
    payment_method: 'razorpay',
    payment_status: 'paid',
    refund_status: 'pending',
    refunded_amount: 0,
    cancelled_by: 'customer',
    cancel_reason: null,
    customer_help_message: null,
    cancellation_stage: 3,
    cancellation_refund_amount: 100,
    rider_id: null,
    rider_phone: null,
    riders: null,
    ...overrides,
  } as CancelledOrder;
}

export function makeCancelledReturn(
  overrides: Partial<CancelledReturn> = {},
): CancelledReturn {
  return {
    order_id: '11111111-1111-4111-8111-111111111111',
    status: 'pending',
    created_at: '2027-01-01T09:01:00.000Z',
    confirmed_by: null,
    handed_back_at: null,
    force_closed_at: null,
    penalty_amount: 0,
    penalty_reason: null,
    ...overrides,
  } as CancelledReturn;
}

export function makeCompletedOrder(
  overrides: Partial<CompletedOrder> = {},
): CompletedOrder {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    friendly_id: 'ORD-0002',
    order_status: 'delivered',
    created_at: '2027-01-01T09:00:00.000Z',
    delivered_at: '2027-01-01T09:30:00.000Z',
    auto_completed_at: null,
    customer_name: 'Riya',
    customer_phone: '9876543210',
    delivery_address: '12 Main Road',
    items: [{ id: 'i1', name: 'Paneer', quantity: 2, price: 100 }],
    total_amount: 200,
    payment_method: 'razorpay',
    payment_status: 'paid',
    refund_status: null,
    refunded_amount: 0,
    cancelled_by: null,
    cancellation_refund_amount: 0,
    cancellation_stage: null,
    rider_id: 'rider-1',
    rider_phone: '9000000000',
    manual_dispatch: false,
    delivery_override_at: null,
    riders: { name: 'Ravi', phone: '9000000000' },
    ...overrides,
  } as CompletedOrder;
}
