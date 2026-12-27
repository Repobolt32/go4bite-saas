// Context7: Razorpay order entity shape from orders.create() response
export interface RazorpayOrderResponse {
  id: string;
  entity: string;
  amount: number;
  amount_paid: number;
  amount_due: number;
  currency: string;
  receipt?: string;
  status: 'created' | 'attempted' | 'paid';
  attempts: number;
  // Context7: notes is a key-value pair of strings in Razorpay's API
  notes: Record<string, string>;
  created_at: number;
}

// Context7: Checkout modal response shape after successful payment
export interface RazorpayPaymentCallback {
  razorpay_payment_id: string;
  razorpay_order_id: string;
  razorpay_signature: string;
}

export interface RazorpayErrorResponse {
  error: {
    code: string;
    description: string;
    source: string;
    step: string;
    reason: string;
    metadata: {
      order_id: string;
      payment_id: string;
    };
  };
}

export interface RazorpayOptions {
  key: string | undefined;
  amount: number;
  currency: string;
  name: string;
  description: string;
  order_id: string;
  handler: (response: RazorpayPaymentCallback) => Promise<void>;
  prefill?: {
    name?: string;
    email?: string;
    contact?: string;
  };
  theme?: {
    color?: string;
  };
  method?: {
    upi?: boolean;
    card?: boolean;
    netbanking?: boolean;
    wallet?: boolean;
    emi?: boolean;
    paylater?: boolean;
  };
  modal?: {
    ondismiss?: () => void;
  };
  config?: {
    display?: {
      blocks?: Record<string, {
        name: string;
        instruments: Array<{
          method: string;
          protocols?: string[];
          apps?: string[];
        }>;
      }>;
      sequence?: string[];
      preferences?: {
        show_default_blocks?: boolean;
      };
    };
  };
}

// Internal DB order status lifecycle — must match supabase/migrations/* orders_order_status_check
export type OrderStatus =
  | 'created'
  | 'confirmed'
  | 'preparing'
  | 'ready'
  | 'out_for_delivery'
  | 'delivered'
  | 'cancelled';

// Internal DB payment status (maps to Razorpay payment states + refund lifecycle)
export type PaymentStatus =
  | 'pending'
  | 'paid'
  | 'failed'
  | 'requires_refund'
  | 'refund_processing'
  | 'refunded';

// verifyPaymentSignature result discriminant: true = money captured AND saved;
// refund_pending = money captured but the order was already cancelled, so the
// checkout UI must not show "order placed".
export type VerifyPaymentOutcome = 'paid' | 'refund_pending';

export interface VerifyPaymentResult {
  success: boolean;
  error?: string;
  message?: string;
  data?: { outcome: VerifyPaymentOutcome };
}

