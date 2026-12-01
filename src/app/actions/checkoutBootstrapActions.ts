'use server';

import { getPublicPaymentConfig } from './paymentSettingsActions';
import { getPublicCheckoutConfig } from './restaurantProfileActions';
import { getActiveOffers } from './offerActions';

export interface CheckoutBootstrapData {
  payment: {
    onlinePayEnabled: boolean;
    keyId: string | null;
  };
  tax: {
    taxEnabled: boolean;
    gstRate: number;
  };
  offers: Array<Record<string, unknown>>;
}

export async function getCheckoutBootstrap(): Promise<{
  success: boolean;
  data?: CheckoutBootstrapData;
  error?: string;
}> {
  try {
    const [payment, checkoutRes, offersRes] = await Promise.all([
      getPublicPaymentConfig().catch(() => ({
        onlinePayEnabled: Boolean(process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID),
        keyId: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID ?? null,
      })),
      getPublicCheckoutConfig().catch(() => ({
        success: true,
        data: { taxEnabled: false, gstRate: 5 },
      })),
      getActiveOffers().catch(() => ({
        success: true,
        data: [],
      })),
    ]);

    const tax = (checkoutRes.success && checkoutRes.data)
      ? checkoutRes.data
      : { taxEnabled: false, gstRate: 5 };

    const offers = (offersRes.success && Array.isArray(offersRes.data))
      ? offersRes.data
      : [];

    return {
      success: true,
      data: {
        payment,
        tax,
        offers,
      },
    };
  } catch {
    return {
      success: true,
      data: {
        payment: {
          onlinePayEnabled: Boolean(process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID),
          keyId: process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID ?? null,
        },
        tax: { taxEnabled: false, gstRate: 5 },
        offers: [],
      },
    };
  }
}

