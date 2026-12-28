"use client";

import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useCart } from '@/hooks/useCart';
import { createOrder, generateRazorpayOrder, verifyPaymentSignature, quoteOrder, cancelOrder } from '@/app/actions/orderActions';
import { getActiveOffers } from '@/app/actions/offerActions';
import { getCheckoutBootstrap, getPhoneOrderEligibility } from '@/app/actions/checkoutBootstrapActions';
import { applyOffers, type ActiveOffer, type OfferResult } from '@/lib/offers';
import { motion, AnimatePresence } from 'framer-motion';
import { Phone, User, MapPin, CreditCard, Smartphone, Loader2, Navigation, Tag, RefreshCw, AlertTriangle } from 'lucide-react';
import Script from 'next/script';
import BillDetails from '@/components/BillDetails';
import { computeBillMath } from '@/lib/billMath';
import { getCheckoutIdempotencyKey, clearCheckoutIdempotencyKey } from '@/lib/checkoutIdempotency';
import { RazorpayPaymentCallback, RazorpayOptions, RazorpayErrorResponse } from '@/types/payment';
import { calculateDeliveryFee, DEFAULT_DELIVERY_FEE_CONFIG } from '@/lib/deliveryFee';
import { estimateRoadRoute } from '@/lib/batch';
import { getRestoCoordinates } from '@/lib/validation';
import { restaurant } from '../../config/restaurant';
import { logger } from '@/lib/logger';
import { readAddressBook, type SavedAddress } from '@/lib/addressBook';
import AddAddressSheet, { type DeliveryLocationState, type LocationStatus } from '@/components/AddAddressSheet';
import { DELIVERY_ADDRESS_ERROR, isValidDeliveryAddress } from '@/lib/deliveryAddress';
import { readCustomerCache, saveCustomerCache, saveSelectedDeliveryLocation } from '@/lib/customerCache';
import {
  CANCEL_FREE_WINDOW_SECONDS,
  DEFAULT_CANCELLATION_POLICY,
  cancellationPolicyCopy,
  type CancellationPolicyCopyInput,
} from '@/lib/cancellation';
// BUG-055 fix lives in AddAddressSheet: store the google.maps.MapsEventListener handle and remove it on cleanup.

const DEFAULT_BOOTSTRAP_CANCELLATION_POLICY: CancellationPolicyCopyInput = {
  freeWindowSeconds: CANCEL_FREE_WINDOW_SECONDS,
  feeType: DEFAULT_CANCELLATION_POLICY.type,
  feeValue: DEFAULT_CANCELLATION_POLICY.value,
};

type OnlineCheckoutMode = 'upi' | 'full';

function isFiniteCoordinate(value: number | null): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function locationStatusClasses(type: LocationStatus['type']): string {
  switch (type) {
    case 'success':
      return 'text-green-600';
    case 'error':
      return 'text-red-600';
    default:
      return 'text-amber-600';
  }
}

declare global {
  interface Window {
    Razorpay: new (options: RazorpayOptions) => {
      on: (event: string, callback: (res: RazorpayErrorResponse) => void) => void;
      open: () => void;
    };
  }
}

export default function CheckoutForm({
  tenantId,
  restoCoords,
  feeConfig,
  onOffersApplied,
  onTaxConfigChange,
}: {
  tenantId: string | null;
  restoCoords?: { lat: number; lng: number } | null;
  feeConfig?: import('@/lib/deliveryFee').DeliveryFeeConfig | null;
  onOffersApplied?: (result: OfferResult) => void;
  onTaxConfigChange?: (cfg: { taxEnabled: boolean; gstRate: number }) => void;
}) {
  const router = useRouter();
  const { items, totalPrice, clearCart, mounted } = useCart();
  const restoCoordsRef = useRef(restoCoords);
  useEffect(() => {
    restoCoordsRef.current = restoCoords;
  }, [restoCoords]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [whatsappOptIn, setWhatsappOptIn] = useState(false);
  const isSubmittingRef = useRef(false);
  // Tracks an opened Razorpay popup with no terminal callback yet, so a
  // return-from-background can recover instead of sticking on the overlay.
  const awaitingPopupRef = useRef(false);
  // Set when a visibilitychange fires while NO popup callback is pending
  // (e.g. backgrounded during server-side payment init). The next popup
  // open then resets immediately instead of stranding the overlay.
  const interruptedRef = useRef(false);

  const resetToRetryable = (reason: string) => {
    console.warn(`[CheckoutForm] ${reason}; resetting to a retryable state.`);
    awaitingPopupRef.current = false;
    interruptedRef.current = false;
    isSubmittingRef.current = false;
    setLoading(false);
    setError('Payment was interrupted (no response from the payment window). No amount was charged — please try again.');
  };

  useEffect(() => {
    router.prefetch?.('/checkout/success');
  }, [router]);

  useEffect(() => {
    if (mounted && items.length === 0) clearCheckoutIdempotencyKey();
  }, [mounted, items.length]);

  useEffect(() => {
    const onVisible = () => {
      // NOTE: intentionally not gated on document.visibilityState — in
      // headless/backgrounded contexts the state string is unreliable, and
      // any visibilitychange while payment is in flight means the payment
      // window is no longer driving the UI. Duplicate submits stay safe
      // via the dismissed-popup order-reuse ref.
      if (awaitingPopupRef.current) {
        resetToRetryable('Returned with a payment popup pending and no callback');
      } else {
        interruptedRef.current = true;
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
  // Stale-bundle guard (OpenBug 7.4): compares the bundled build ID with
  // the server's /api/version. Fail-open on any fetch problem so checkout
  // never blocks when versioning is unavailable.
  const isBundleStale = async (): Promise<boolean> => {
    try {
      const own = process.env.NEXT_PUBLIC_APP_BUILD_ID ?? 'unversioned';
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3000);
      try {
        const res = await fetch('/api/version', { signal: ctrl.signal });
        if (!res.ok) return false;
        const data = (await res.json()) as { buildId?: string };
        return !!data.buildId && !!own && data.buildId !== own;
      } finally {
        clearTimeout(timer);
      }
    } catch {
      return false;
    }
  };

  const staleBundleMessage = () =>
    `A newer version of ${restaurant.name} is available. Please refresh the page to update, then place your order again.`;
  // Dismiss-retry reuse: after a Razorpay popup dismiss, the next submit
  // with an unchanged cart reuses the already-created order row instead of
  // orphaning it (OpenBug 3.3). Server reuses the Razorpay order per row.
  const pendingOrderRef = useRef<{ orderId: string; cartKey: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const [priceConfirm, setPriceConfirm] = useState<{ displayed: number; server: number; orderId: string | null; cod: boolean; mode: OnlineCheckoutMode } | null>(null);
  const consentRef = useRef<number | null>(null);
  // Online-pay availability + active key id are driven exclusively by the tenant
  // checkout bootstrap (never by client build-time env vars).
  const [paymentCfg, setPaymentCfg] = useState<{ enabled: boolean; keyId: string | null }>({
    enabled: false,
    keyId: null,
  });
  const isTestMode = paymentCfg.keyId?.startsWith('rzp_test_') ?? false;

  const [taxCfg, setTaxCfg] = useState({ taxEnabled: false, gstRate: 5 });

  // S3: COD is a per-tenant policy delivered by the checkout bootstrap. The
  // optimistic default keeps the legacy first paint; the server enforces the
  // tenant rule regardless, and the bootstrap hides it as soon as it loads.
  const [codEnabled, setCodEnabled] = useState(true);
  const [codEligibility, setCodEligibility] = useState<{
    checked: boolean;
    codAllowed: boolean;
    prepaidOnly: boolean;
    message: string | null;
  }>({ checked: false, codAllowed: true, prepaidOnly: false, message: null });

  const [formData, setFormData] = useState({
    name: '',
    phone: '',
    address: '',
    paymentMethod: 'cod' as const,
    lat: null as number | null,
    lng: null as number | null,
  });
  const [locationStatus, setLocationStatus] = useState<LocationStatus>({ type: 'info', message: '' });
  const feeCfg = feeConfig ?? DEFAULT_DELIVERY_FEE_CONFIG;
  const [deliveryFee, setDeliveryFee] = useState<number>(0);
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  // True only when the pin reflects a user-verified delivery spot (GPS fix,
  // saved address, or manual drag). Fallback preview coords are never confirmed.
  const [locationConfirmed, setLocationConfirmed] = useState(false);
  const [activeOffers, setActiveOffers] = useState<ActiveOffer[]>([]);
  const [offersLoading, setOffersLoading] = useState(false);
  const [isRazorpayReady, setIsRazorpayReady] = useState(false);
  const [cancellationPolicy, setCancellationPolicy] = useState<CancellationPolicyCopyInput>(
    DEFAULT_BOOTSTRAP_CANCELLATION_POLICY,
  );

  useEffect(() => {
    let cancelled = false;
    setOffersLoading(true);
    getCheckoutBootstrap()
      .then((res) => {
        if (cancelled || !res.success || !res.data) return;
        const { payment, tax, offers } = res.data;
        setPaymentCfg({ enabled: payment.onlinePayEnabled, keyId: payment.keyId });
        setCodEnabled(res.data.codEnabled === true);
        setTaxCfg(tax);
        setCancellationPolicy(res.data.cancellationPolicy ?? DEFAULT_BOOTSTRAP_CANCELLATION_POLICY);
        onTaxConfigChange?.(tax);
        if (Array.isArray(offers) && offers.length > 0) {
          setActiveOffers(offers.map((o: Record<string, unknown>) => ({
            id: o.id as string,
            type: o.type as 'discount_percent' | 'free_delivery',
            config: o.config as ActiveOffer['config'],
          })));
        }
      })
      .catch(() => {
        // Keep fail-closed initial paymentCfg on bootstrap failure.
      })
      .finally(() => {
        if (!cancelled) setOffersLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [onTaxConfigChange]);

  useEffect(() => {
    if (typeof window !== 'undefined' && typeof window.Razorpay !== 'undefined') {
      setIsRazorpayReady(true);
    }
  }, []);

  // S3: once the phone is complete, ask the server whether COD is allowed for
  // this tenant/phone. The check returns policy booleans only, so the customer
  // sees a restriction before submitting the whole form.
  useEffect(() => {
    const phone = formData.phone.trim();
    if (!codEnabled || !/^\d{10}$/.test(phone)) {
      setCodEligibility({ checked: false, codAllowed: true, prepaidOnly: false, message: null });
      return;
    }
    let cancelled = false;
    getPhoneOrderEligibility(phone)
      .then((res) => {
        if (cancelled) return;
        if (!res.success || !res.data) {
          // Fail closed on the client; createOrder still enforces server-side.
          setCodEligibility({
            checked: true,
            codAllowed: false,
            prepaidOnly: false,
            message: 'Cash on Delivery could not be checked right now. Please pay online.',
          });
          return;
        }
        const { codAllowed, prepaidOnly } = res.data;
        setCodEligibility({
          checked: true,
          codAllowed,
          prepaidOnly,
          message: codAllowed
            ? null
            : 'Cash on Delivery is unavailable for this phone at this restaurant. Please pay online or contact the restaurant.',
        });
      })
      .catch(() => {
        if (!cancelled) {
          setCodEligibility({
            checked: true,
            codAllowed: false,
            prepaidOnly: false,
            message: 'Cash on Delivery could not be checked right now. Please pay online.',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [codEnabled, formData.phone]);

  const fetchOffers = useCallback(async () => {
    setOffersLoading(true);
    try {
      const res = await getActiveOffers();
      if (res.success && res.data) {
        setActiveOffers(res.data.map((o: Record<string, unknown>) => ({
          id: o.id as string,
          type: o.type as 'discount_percent' | 'free_delivery',
          config: o.config as ActiveOffer['config'],
        })));
      }
    } finally {
      setOffersLoading(false);
    }
  }, [setOffersLoading, setActiveOffers]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const book = readAddressBook(tenantId);
      setSavedAddresses(book);
      const cached = readCustomerCache(tenantId);
      setFormData(prev => ({
        ...prev,
        name: cached?.name ?? '',
        phone: cached?.phone ?? '',
        address: cached?.address ?? '',
        lat: cached?.lat ?? null,
        lng: cached?.lng ?? null,
      }));

      const cachedCoords =
        cached &&
        isFiniteCoordinate(cached.lat) &&
        isFiniteCoordinate(cached.lng) &&
        cached.lat >= -90 &&
        cached.lat <= 90 &&
        cached.lng >= -180 &&
        cached.lng <= 180
          ? { lat: cached.lat, lng: cached.lng }
          : null;

      // Default selection: cached last-used address when it matches a saved
      // entry, else the most recently saved entry. A default selection must
      // never open the map — that is a billable map load the customer did not
      // ask for. Saved entries already carry their server-computed distanceKm.
      const matched = cachedCoords
        ? book.find(a => a.lat === cachedCoords.lat && a.lng === cachedCoords.lng) ?? null
        : null;
      const defaultAddress =
        matched ??
        (book.length > 0
          ? book.reduce((latest, a) => (a.savedAt >= latest.savedAt ? a : latest))
          : null);

      if (defaultAddress) {
        setSelectedAddressId(defaultAddress.id);
        setFormData(prev => ({
          ...prev,
          address: defaultAddress.address,
          lat: defaultAddress.lat,
          lng: defaultAddress.lng,
        }));
        setDeliveryFee(calculateDeliveryFee(defaultAddress.distanceKm, feeCfg));
        setLocationConfirmed(true);
        setLocationStatus({ type: 'info', message: 'Saved address selected — fee is exact' });
      } else if (cachedCoords) {
        // No saved entry: keep the legacy last-used-location hydration. The
        // map stays closed — the location row opens the sheet on request.
        setLocationStatus({
          type: 'info',
          message: 'Using your last delivery location — tap the delivery location to adjust the pin',
        });
        // Saved location was confirmed by the customer when it was cached
        // — hydrating it does not require a fresh pin drag.
        setLocationConfirmed(true);
        try {
          const { lat: restoLat, lng: restoLng } = (restoCoordsRef.current ?? getRestoCoordinates());
          const est = estimateRoadRoute(
            { lat: restoLat, lng: restoLng },
            { lat: cachedCoords.lat, lng: cachedCoords.lng }
          );
          setDeliveryFee(calculateDeliveryFee(est.distanceKm, feeCfg));
        } catch (err) {
          console.error('[CheckoutForm] failed to estimate fee from cached location:', err);
          setDeliveryFee(0);
        }
      } else {
        setSelectedAddressId(null);
        setDeliveryFee(0);
        setLocationConfirmed(false);
        setLocationStatus({ type: 'info', message: '' });
      }
    } catch (err) {
      logger.error('[CheckoutForm] Failed to hydrate customer address cache', err);
    }
  }, [fetchOffers, feeCfg, tenantId]);

  const handleLocationChange = useCallback((next: DeliveryLocationState) => {
    setFormData(prev => ({ ...prev, address: next.address, lat: next.lat, lng: next.lng }));
    setDeliveryFee(next.deliveryFee);
    setLocationConfirmed(next.confirmed);
    setSelectedAddressId(next.selectedAddressId);
    setLocationStatus(next.status);
    if (
      next.confirmed &&
      isFiniteCoordinate(next.lat) &&
      isFiniteCoordinate(next.lng) &&
      isValidDeliveryAddress(next.address)
    ) {
      saveSelectedDeliveryLocation(tenantId, {
        address: next.address,
        lat: next.lat,
        lng: next.lng,
      });
    }
  }, [tenantId]);

  const offerResult = useMemo(() => applyOffers(totalPrice, deliveryFee, activeOffers), [totalPrice, deliveryFee, activeOffers]);

  const bill = useMemo(() => computeBillMath({
    itemsSubtotal: totalPrice,
    discountAmount: offerResult.discountAmount,
    deliveryFee: offerResult.finalDeliveryFee,
    taxEnabled: taxCfg.taxEnabled,
    gstRate: taxCfg.gstRate,
  }), [totalPrice, offerResult.discountAmount, offerResult.finalDeliveryFee, taxCfg.taxEnabled, taxCfg.gstRate]);
  const payableTotal = bill.total;

  useEffect(() => {
    onOffersApplied?.(offerResult);
  }, [offerResult, onOffersApplied]);

  const buildOrderPayload = (paymentMethod: 'online' | 'cod') => ({
    customer_name: formData.name,
    customer_phone: formData.phone,
    delivery_address: formData.address.trim(),
    items: items,
    total_amount: payableTotal,
    payment_method: paymentMethod,
    lat: formData.lat!,
    lng: formData.lng!,
    whatsapp_opt_in: whatsappOptIn,
  });

  // P9: stable idempotency key per cart attempt. Retries after a network
  // failure or page reload reuse the key so the server returns the existing
  // order instead of creating a duplicate.
  const idempotencyFingerprint = (paymentMethod: 'online' | 'cod') =>
    JSON.stringify({
      paymentMethod,
      phone: formData.phone,
      items: [...items]
        .map((item) => [item.id, item.quantity] as const)
        .sort((a, b) => a[0].localeCompare(b[0])),
      total: payableTotal,
      address: formData.address,
      lat: formData.lat ?? null,
      lng: formData.lng ?? null,
    });

  const finishCOD = (orderId: string) => {
    clearCheckoutIdempotencyKey();
    saveCustomerCache(tenantId, formData);
    clearCart();
    router.push(`/checkout/success?order_id=${orderId}`);
  };

  const handlePriceDismiss = () => {
    consentRef.current = null;
    if (priceConfirm?.orderId) {
      const { orderId } = priceConfirm;
      if (pendingOrderRef.current?.orderId === orderId) pendingOrderRef.current = null;
      clearCheckoutIdempotencyKey();
      cancelOrder(orderId, 'Price changed — order not confirmed by customer').catch((err: unknown) =>
        console.error('[CheckoutForm] failed to cancel stranded order:', orderId, err)
      );
    }
    setPriceConfirm(null);
  };

  const handlePriceConsent = async () => {
    if (!priceConfirm) return;
    consentRef.current = priceConfirm.server;
    const { orderId, cod, mode } = priceConfirm;
    setPriceConfirm(null);
    if (orderId) {
      if (cod) {
        finishCOD(orderId);
        return;
      }
      try {
        await openRazorpayFor(orderId, null, mode);
      } catch (err: unknown) {
        console.error('[CheckoutForm] consent payment reopen failed:', err);
        setError(err instanceof Error ? err.message : 'An unexpected error occurred');
        setLoading(false);
        isSubmittingRef.current = false;
      }
      return;
    }
    // Quote-flavor consent: nothing was persisted — re-run the flow; the
    // consentRef now matches the quoted total so no modal reappears.
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setLoading(true);
    setError(null);
    if (cod) await runCODFlow();
    else await runOnlineFlow(mode);
  };

  const openRazorpayFor = async (
    orderId: string,
    priorFinalDisplayed: number | null,
    mode: OnlineCheckoutMode = 'full',
  ): Promise<boolean> => {
    const rzpData = await generateRazorpayOrder(orderId);
    if (!rzpData.success || !rzpData.razorpayOrderId) {
      throw new Error(rzpData.error || 'Failed to initialize payment');
    }
    const rzpTotal = rzpData.amount / 100;
    if (offerResult && priorFinalDisplayed !== null && consentRef.current !== rzpTotal && Math.abs(rzpTotal - priorFinalDisplayed) > 0.005) {
      setPriceConfirm({ displayed: priorFinalDisplayed, server: rzpTotal, orderId, cod: false, mode });
      // keep loading guard consistent with early exit; outer handleSubmit will clean up
      setLoading(false);
      isSubmittingRef.current = false;
      return false;
    }
    let modalOpenedInner = false;
    try {
      const isUpiOnly = mode === 'upi';
      const razorpayConfig: RazorpayOptions['config'] = isUpiOnly
        ? {
            display: {
              blocks: {
                upi: {
                  name: isTestMode ? 'Pay via UPI Apps (Sandbox Friendly)' : 'Pay via UPI',
                  instruments: [
                    {
                      method: 'upi',
                      ...(isTestMode ? { protocols: ['vpa'] } : {}),
                      apps: ['google_pay', 'phonepe', 'paytm'],
                    },
                  ],
                },
              },
              sequence: ['block.upi'],
              preferences: {
                show_default_blocks: false,
              },
            },
          }
        : isTestMode
          ? {
              display: {
                blocks: {
                  upi: {
                    name: 'Pay via UPI Apps (Sandbox Friendly)',
                    instruments: [
                      {
                        method: 'upi',
                        protocols: ['vpa'],
                        apps: ['google_pay', 'phonepe', 'paytm'],
                      },
                    ],
                  },
                },
                sequence: ['block.upi'],
                preferences: {
                  show_default_blocks: true,
                },
              },
            }
          : undefined;
      const options = {
        key: rzpData.keyId ?? paymentCfg.keyId ?? undefined,
        amount: rzpData.amount,
        currency: rzpData.currency,
        name: restaurant.name,
        description: `Order #${orderId.slice(-6)}`,
        order_id: rzpData.razorpayOrderId,
        handler: async function (response: RazorpayPaymentCallback) {
          console.log('[CheckoutForm] Razorpay handler success, starting verification...', response.razorpay_payment_id);
          setLoading(true);
          try {
            const verifyResult = await verifyPaymentSignature(response);
            if (verifyResult.success) {
              if (verifyResult.data?.outcome === 'refund_pending') {
                // Money was captured, but the order was already cancelled and a
                // refund is queued. Never show the success page for this case.
                clearCheckoutIdempotencyKey();
                saveCustomerCache(tenantId, formData);
                pendingOrderRef.current = null;
                clearCart();
                setError(
                  'Your payment was received, but this order had already been cancelled. A refund is being processed automatically.',
                );
              } else {
                console.log('[CheckoutForm] SUCCESS: Payment verified, clearing cart and redirecting...');
                clearCheckoutIdempotencyKey();
                saveCustomerCache(tenantId, formData);
                pendingOrderRef.current = null;
                clearCart();
                router.push(`/checkout/success?order_id=${orderId}`);
              }
            } else {
              const errorMsg = verifyResult.error || 'Payment verification failed';
              console.error('[CheckoutForm] FAILURE: Verification rejected by server:', errorMsg);
              setError(errorMsg);
            }
          } catch (err) {
            console.error('[CheckoutForm] CRITICAL ERROR during signature verification:', err);
            setError('An error occurred while verifying your payment. Please contact support.');
          } finally {
            awaitingPopupRef.current = false;
            setLoading(false);
            isSubmittingRef.current = false;
          }
        },
        prefill: {
          name: formData.name,
          contact: formData.phone,
        },
        theme: {
          color: "#E11D48",
        },
        method: isUpiOnly
          ? {
              upi: true,
              card: false,
              netbanking: false,
              wallet: false,
              emi: false,
              paylater: false,
            }
          : undefined,
        modal: {
          ondismiss: function () {
            console.log('[CheckoutForm] Modal dismissed by user');
            consentRef.current = null;
            awaitingPopupRef.current = false;
            setLoading(false);
            isSubmittingRef.current = false;
          }
        },
        config: razorpayConfig
      } satisfies RazorpayOptions;
      if (!options.key) {
        console.error('[CheckoutForm] Razorpay key is MISSING (env or dashboard). Payment will likely fail.');
        throw new Error('Payment system configuration error (Missing Client Key). Please contact support.');
      }
      const paymentObject = new window.Razorpay(options);
      paymentObject.on('payment.failed', (response: RazorpayErrorResponse) => {
        const errorDesc = response.error.description || 'Payment failed';
        console.error('[CheckoutForm] Razorpay payment.failed event:', errorDesc);
        setError(errorDesc);
        consentRef.current = null;
        awaitingPopupRef.current = false;
        setLoading(false);
        isSubmittingRef.current = false;
      });
      paymentObject.open();
      awaitingPopupRef.current = true;
      if (interruptedRef.current) {
        resetToRetryable('Popup opened after an interruption was recorded');
      }
      modalOpenedInner = true;
      return true;
    } finally {
      if (!modalOpenedInner) {
        setLoading(false);
        isSubmittingRef.current = false;
      }
    }
    return modalOpenedInner;
  };

  const runCODFlow = async (): Promise<void> => {
    try {
      if (!isValidDeliveryAddress(formData.address)) throw new Error(DELIVERY_ADDRESS_ERROR);
      if (!locationConfirmed) {
        throw new Error('Please drag the map pin to your exact delivery address before ordering.');
      }
      if (!isFiniteCoordinate(formData.lat) || !isFiniteCoordinate(formData.lng)) {
        throw new Error('Delivery location is required');
      }

      // A4b: consent BEFORE creation — quote the server total with no DB write.
      const quote = await quoteOrder(buildOrderPayload('cod'));
      if (!quote.success) {
        throw new Error(quote.error || 'Failed to confirm order total');
      }
      const quotedTotal = Number(quote.data.total_amount);
      if (consentRef.current !== quotedTotal && Math.abs(quotedTotal - payableTotal) > 0.005) {
        setPriceConfirm({ displayed: payableTotal, server: quotedTotal, orderId: null, cod: true, mode: 'full' });
        return;
      }

      const result = await createOrder({
        ...buildOrderPayload('cod'),
        idempotency_key: getCheckoutIdempotencyKey(idempotencyFingerprint('cod')),
        whatsapp_opt_in: whatsappOptIn,
      });
      if (!result.success || !result.data) {
        throw new Error(result.error || 'Failed to place COD order');
      }
      // TOCTOU defense: request can drift between quote and create.
      const serverTotal = Number((result.data as { total_amount: number }).total_amount);
      if (consentRef.current !== serverTotal && Math.abs(serverTotal - payableTotal) > 0.005) {
        setPriceConfirm({ displayed: payableTotal, server: serverTotal, orderId: result.data.id, cod: true, mode: 'full' });
        return;
      }

      console.log('[CheckoutForm] COD SUCCESS: Order ID', result.data.id);
      finishCOD(result.data.id);
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : 'An unexpected error occurred';
      console.error('[CheckoutForm] handleCOD error:', errorMsg);
      setError(errorMsg);
    } finally {
      setLoading(false);
      isSubmittingRef.current = false;
    }
  };

  const handleCOD = async () => {
    if (isSubmittingRef.current) return;
    // Claim the guard synchronously: an earlier version set it only after
    // `await isBundleStale()`, so a rapid second click sailed through the
    // check during the await and placed a duplicate order (failure-path 2.5a).
    isSubmittingRef.current = true;
    if (items.length === 0) { isSubmittingRef.current = false; return; }
    if (await isBundleStale()) {
      setError(staleBundleMessage());
      isSubmittingRef.current = false;
      return;
    }
    console.log('[CheckoutForm] handleCOD START: initiating COD order placement...');
    setLoading(true);
    setError(null);
    await runCODFlow();
  };

  const runOnlineFlow = async (mode: OnlineCheckoutMode = 'full'): Promise<boolean> => {
    let modalOpened = false;
    try {
      if (!isValidDeliveryAddress(formData.address)) throw new Error(DELIVERY_ADDRESS_ERROR);
      if (!paymentCfg.enabled) {
        setError('Online payments are currently unavailable. Please use Cash on Delivery.');
        return false;
      }
      if (typeof window.Razorpay === 'undefined') {
        console.error('[CheckoutForm] Razorpay SDK not loaded');
        throw new Error('Payment system is still loading. Please try again in a few seconds.');
      }
      if (!locationConfirmed) {
        throw new Error('Please drag the map pin to your exact delivery address before ordering.');
      }
      if (!isFiniteCoordinate(formData.lat) || !isFiniteCoordinate(formData.lng)) {
        throw new Error('Delivery location is required');
      }

      console.log('[CheckoutForm] STEP 1: Calling createOrder...');
      const cartKey = JSON.stringify({
        items,
        total: payableTotal,
        phone: formData.phone,
        address: formData.address,
        lat: formData.lat,
        lng: formData.lng,
      });
      let orderId: string;
      let serverTotalFromCreate: number | null = null;
      if (pendingOrderRef.current && pendingOrderRef.current.cartKey === cartKey) {
        orderId = pendingOrderRef.current.orderId;
        console.log('[CheckoutForm] STEP 1 REUSE: Dismissed-popup order', orderId);
      } else {
        const stalePending = pendingOrderRef.current;
        if (stalePending) {
          pendingOrderRef.current = null;
          clearCheckoutIdempotencyKey();
          cancelOrder(
            stalePending.orderId,
            'Delivery details changed — order not confirmed by customer',
          ).catch((err: unknown) =>
            console.error('[CheckoutForm] failed to cancel stranded order:', stalePending.orderId, err)
          );
        }
        // A4b: consent BEFORE creation — quote the server total with no DB write.
        const quote = await quoteOrder(buildOrderPayload('online'));
        if (!quote.success) {
          throw new Error(quote.error || 'Failed to confirm order total');
        }
        const quotedTotal = Number(quote.data.total_amount);
        if (consentRef.current !== quotedTotal && Math.abs(quotedTotal - payableTotal) > 0.005) {
          setPriceConfirm({ displayed: payableTotal, server: quotedTotal, orderId: null, cod: false, mode });
          return false;
        }

        const result = await createOrder({
          ...buildOrderPayload('online'),
          idempotency_key: getCheckoutIdempotencyKey(idempotencyFingerprint('online')),
          whatsapp_opt_in: whatsappOptIn,
        });
        if (!result.success || !result.data) {
          console.error('[CheckoutForm] STEP 1 FAILURE:', result.error);
          throw new Error(result.error || 'Failed to place order');
        }
        orderId = result.data.id;
        serverTotalFromCreate = Number((result.data as { total_amount: number }).total_amount);
      }

      console.log('[CheckoutForm] STEP 1 SUCCESS: Order ID', orderId);
      pendingOrderRef.current = { orderId, cartKey };
      if (serverTotalFromCreate !== null && consentRef.current !== serverTotalFromCreate && Math.abs(serverTotalFromCreate - payableTotal) > 0.005) {
        setPriceConfirm({ displayed: payableTotal, server: serverTotalFromCreate, orderId, cod: false, mode });
        return false;
      }
      modalOpened = await openRazorpayFor(orderId, payableTotal, mode);
    } catch (err: unknown) {
      const errorMessage = err instanceof Error ? err.message : 'An unexpected error occurred';
      console.error('[CheckoutForm] handleSubmit top-level error:', errorMessage);
      setError(errorMessage);
    } finally {
      if (!modalOpened) {
        setLoading(false);
        isSubmittingRef.current = false;
      }
    }
    return modalOpened;
  };

  const beginOnlineCheckout = async (mode: OnlineCheckoutMode) => {
    if (isSubmittingRef.current) {
      console.log('[CheckoutForm] handleSubmit BLOCKED: already submitting (ref guard)');
      return;
    }
    // Claim the guard synchronously (see handleCOD): setting it only after
    // `await isBundleStale()` lets a rapid second submit through the check.
    isSubmittingRef.current = true;
    if (items.length === 0) {
      console.log('[CheckoutForm] handleSubmit BLOCKED: items empty');
      isSubmittingRef.current = false;
      return;
    }
    if (await isBundleStale()) {
      console.log('[CheckoutForm] handleSubmit BLOCKED: stale bundle');
      setError(staleBundleMessage());
      isSubmittingRef.current = false;
      return;
    }
    if (!paymentCfg.enabled) {
      setError('Online payments are currently unavailable. Please use Cash on Delivery.');
      isSubmittingRef.current = false;
      return;
    }
    setLoading(true);
    setError(null);
    interruptedRef.current = false;
    await runOnlineFlow(mode);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await beginOnlineCheckout('full');
  };

  if (!mounted) return <div className="h-96 flex items-center justify-center"><Loader2 className="animate-spin text-primary" /></div>;

  const selectedSavedAddress = savedAddresses.find(a => a.id === selectedAddressId) ?? null;
  const trimmedAddress = formData.address.trim();
  const sheetInitialLocation: DeliveryLocationState = {
    address: formData.address,
    lat: locationConfirmed ? formData.lat : null,
    lng: locationConfirmed ? formData.lng : null,
    deliveryFee,
    confirmed: locationConfirmed,
    selectedAddressId,
    status: locationStatus,
  };
  const hasValidCoords =
    locationConfirmed &&
    isFiniteCoordinate(formData.lat) &&
    isFiniteCoordinate(formData.lng);
  const hasValidLocation =
    hasValidCoords && isValidDeliveryAddress(formData.address);
  const onlineButtonsDisabled =
    loading || items.length === 0 || !hasValidLocation || !isRazorpayReady;

  return (
    <>
    <form ref={formRef} onSubmit={handleSubmit} className="space-y-6">
      {/* Compact delivery location row — opens the reusable Add Address sheet */}
      <section className="bg-white p-4 sm:p-6 rounded-bento border-2 border-slate-100 shadow-md">
        <button
          type="button"
          data-testid="delivery-location-row"
          onClick={() => setSheetOpen(true)}
          className="w-full flex items-center justify-between gap-3 text-left group"
        >
          <span className="flex items-center gap-3 min-w-0">
            <span className="p-2 rounded-xl bg-primary/10 shrink-0">
              <MapPin className="text-primary" size={18} />
            </span>
            <span className="min-w-0">
              <span className="block text-[10px] font-black uppercase tracking-widest text-slate-400">
                Delivery location
              </span>
              <span className="block text-sm font-extrabold text-gray-900 truncate">
                {selectedSavedAddress
                  ? `Delivery at ${selectedSavedAddress.label}`
                  : trimmedAddress
                    ? `Delivery at ${trimmedAddress}`
                    : 'Choose delivery location'}
              </span>
              {selectedSavedAddress && trimmedAddress && (
                <span className="block text-[11px] text-slate-600 font-medium truncate">{trimmedAddress}</span>
              )}
            </span>
          </span>
          <span className="text-[10px] font-black uppercase tracking-wider text-primary whitespace-nowrap group-hover:underline">
            Change
          </span>
        </button>
        {!sheetOpen && locationStatus.message && (
          <p className={`text-xs font-bold mt-3 break-words ${locationStatusClasses(locationStatus.type)}`}>
            {locationStatus.message}
          </p>
        )}
      </section>

      {/* Contact Information */}
      <section className="bg-white p-4 sm:p-6 rounded-bento border-2 border-slate-100 shadow-md">
        <h2 className="text-xl font-bold mb-6 flex items-center gap-2">
          <User className="text-primary" size={20} />
          Contact Info
        </h2>

        <div className="space-y-4">
          <div>
            <label htmlFor="customer-name" className="block text-xs font-black uppercase tracking-widest text-slate-400 mb-2 cursor-pointer">Full Name</label>
            <div className="relative">
              <User className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
              <input
                id="customer-name"
                name="name"
                autoComplete="name"
                required
                type="text"
                placeholder="John Doe"
                className="w-full pl-10 pr-4 py-4 bg-gray-50 border-2 border-slate-100 rounded-2xl focus:ring-4 focus:ring-primary/10 focus:border-primary transition-all outline-none font-bold text-gray-900"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              />
            </div>
          </div>

          <div>
            <label htmlFor="customer-phone" className="block text-xs font-black uppercase tracking-widest text-slate-400 mb-2 cursor-pointer">Phone Number</label>
            <div className="relative">
              <Phone className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={18} />
              <input
                id="customer-phone"
                name="phone"
                autoComplete="tel"
                inputMode="numeric"
                required
                type="tel"
                pattern="[0-9]{10}"
                minLength={10}
                maxLength={10}
                placeholder="9876543210"
                className="w-full pl-10 pr-4 py-4 bg-gray-50 border-2 border-slate-100 rounded-2xl focus:ring-4 focus:ring-primary/10 focus:border-primary transition-all outline-none font-bold text-gray-900"
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
              />
            </div>
          </div>
        </div>
      </section>

      {/* WhatsApp Updates Opt-in */}
      <div className="bg-white p-4 rounded-bento border-2 border-slate-50 shadow-sm flex items-start sm:items-center gap-3">
        <input
          type="checkbox"
          id="whatsapp-opt-in"
          checked={whatsappOptIn}
          onChange={(e) => setWhatsappOptIn(e.target.checked)}
          className="mt-0.5 sm:mt-0 h-4 w-4 rounded border-slate-300 text-primary focus:ring-primary accent-primary cursor-pointer shrink-0"
        />
        <label
          htmlFor="whatsapp-opt-in"
          className="text-xs font-semibold text-slate-700 cursor-pointer select-none leading-relaxed"
        >
          {formData.phone
            ? `Send order updates & tracking link via WhatsApp to ${formData.phone}`
            : 'Send order updates & tracking link via WhatsApp'}
        </label>
      </div>

      {/* Payment Information Note */}
      <section className="bg-white p-6 rounded-bento border-2 border-slate-50 shadow-sm relative overflow-hidden">
        {isTestMode && (
          <div className="absolute top-0 right-0 bg-amber-500 text-white text-[7px] font-black px-3 py-1 rounded-bl-xl uppercase tracking-widest animate-pulse">
            Sandbox Mode
          </div>
        )}
        {paymentCfg.enabled ? (
          <div className="flex flex-col sm:flex-row sm:items-center gap-4 text-primary bg-primary/5 p-4 rounded-2xl border-2 border-primary/20">
            <CreditCard size={24} strokeWidth={3} className="shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-black uppercase tracking-widest truncate sm:whitespace-normal">Secure Online Payment</p>
              <p className="text-[9px] font-bold text-slate-500 uppercase tracking-tight break-words">Powered by Razorpay • Cards, UPI, Netbanking</p>
            </div>
          </div>
        ) : (
          <div className="flex flex-col sm:flex-row sm:items-center gap-4 text-amber-800 bg-amber-50 p-4 rounded-2xl border-2 border-amber-200">
            <AlertTriangle size={24} strokeWidth={3} className="shrink-0" />
            <div className="min-w-0">
              <p className="text-xs font-black uppercase tracking-widest">Online payment is disabled</p>
              <p className="text-[10px] font-bold tracking-tight break-words">
                {codEnabled
                  ? 'Online payment is not configured for this restaurant. Pay with Cash on Delivery.'
                  : 'Online ordering is currently unavailable. Please contact the restaurant.'}
              </p>
            </div>
          </div>
        )}

        {isTestMode && (
          <div className="mt-4 p-3 bg-amber-50 border border-amber-100 rounded-xl">
            <p className="text-[9px] font-bold text-amber-800 uppercase tracking-tight mb-1">⚠️ Sandbox Scan Limitation</p>
            <p className="text-[8px] text-amber-600 font-bold leading-tight">
              Real apps like PhonePe cannot scan Test QRs. To test UPI, select <span className="text-amber-700">UPI ID / VPA</span> in the modal and type <span className="bg-amber-100 px-1 rounded font-black text-amber-800">success@razorpay</span>
            </p>
          </div>
        )}
      </section>

      {/* Bill Details */}
      <BillDetails
        itemsSubtotal={totalPrice}
        discountAmount={offerResult.discountAmount}
        deliveryFee={offerResult.finalDeliveryFee}
        totalAmount={payableTotal}
        taxEnabled={taxCfg.taxEnabled}
        gstRate={taxCfg.gstRate}
      />
      {offerResult.appliedOffers.length > 0 && (
        <div className="flex items-center justify-between px-2">
          <div className="flex items-center gap-1 text-[9px] font-bold text-primary bg-primary/5 px-3 py-1.5 rounded-xl">
            <Tag size={12} /> {offerResult.appliedOffers.length} offer{offerResult.appliedOffers.length > 1 ? 's' : ''} applied
          </div>
          <button
            type="button"
            onClick={fetchOffers}
            disabled={offersLoading}
            className="flex items-center gap-1 text-[9px] font-bold text-gray-400 hover:text-primary transition-colors"
          >
            <RefreshCw size={12} className={offersLoading ? 'animate-spin' : ''} />
            Refresh
          </button>
        </div>
      )}

      <div
        data-testid="cancellation-policy"
        className="bg-slate-50 border border-slate-100 rounded-2xl p-4"
      >
        <p className="text-xs font-semibold text-slate-600 leading-relaxed">
          {cancellationPolicyCopy(cancellationPolicy)}
        </p>
      </div>

      {error && (
        <div className="bg-red-50 text-red-500 p-4 rounded-xl text-sm font-bold border border-red-100">
          {error}
        </div>
      )}

      {paymentCfg.enabled && (
        <div data-testid="online-payment-actions" className="flex items-stretch gap-3">
          <motion.button
            whileTap={{ scale: 0.98 }}
            disabled={onlineButtonsDisabled}
            type="button"
            onClick={() => {
              const form = formRef.current;
              if (form && typeof form.reportValidity === 'function' && !form.reportValidity()) {
                return;
              }
              void beginOnlineCheckout('upi');
            }}
            className="flex-1 py-4 px-3 bg-white text-primary border-2 border-primary rounded-2xl font-bold text-sm flex flex-col items-center justify-center gap-1.5 disabled:opacity-50 disabled:grayscale transition-all"
          >
            {loading ? (
              <Loader2 className="animate-spin" size={20} />
            ) : (
              <>
                <Smartphone size={18} />
                <span>Pay using PhonePe UPI</span>
              </>
            )}
          </motion.button>

          <motion.button
            whileTap={{ scale: 0.98 }}
            disabled={onlineButtonsDisabled}
            type="submit"
            className="flex-[1.5] py-4 px-4 bg-primary text-white rounded-2xl font-black shadow-xl shadow-primary/30 flex flex-col items-center justify-center gap-0.5 disabled:opacity-50 disabled:grayscale transition-all"
          >
            {loading ? (
              <Loader2 className="animate-spin" size={24} />
            ) : (
              <>
                <span className="text-sm font-bold tracking-wide">₹{payableTotal} TOTAL</span>
                <span className="text-xl font-black">Place Order</span>
              </>
            )}
          </motion.button>
        </div>
      )}

      {codEligibility.message && codEnabled && (
        <div
          role="status"
          className="bg-amber-50 text-amber-800 p-4 rounded-xl text-sm font-bold border border-amber-200"
        >
          {codEligibility.message}
          {!paymentCfg.enabled && (
            <span className="block mt-1 font-semibold">
              Online payment is not configured here, so this phone cannot place an order until the
              restaurant resets the restriction or enables online payment.
            </span>
          )}
        </div>
      )}

      {codEnabled && (
        <motion.button
          whileTap={{ scale: 0.98 }}
          disabled={
            loading ||
            items.length === 0 ||
            !hasValidLocation ||
            (codEligibility.checked && !codEligibility.codAllowed)
          }
          type="button"
          onClick={handleCOD}
          className="w-full py-3 bg-white text-slate-700 rounded-2xl font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50 disabled:grayscale transition-all mt-4 border-2 border-slate-200 hover:border-slate-300 hover:bg-slate-50"
        >
          {loading ? (
            <Loader2 className="animate-spin" size={20} />
          ) : (
            <>
              <Navigation size={16} className="text-red-500" />
              <span>Cash on Delivery</span>
            </>
          )}
        </motion.button>
      )}

      {!paymentCfg.enabled && !codEnabled && (
        <div className="w-full py-4 px-6 bg-slate-50 border border-slate-200 rounded-2xl text-center text-sm font-medium text-slate-500 mt-4">
          Online ordering is currently unavailable.
        </div>
      )}

      <Script
        id="razorpay-checkout-js"
        src="https://checkout.razorpay.com/v1/checkout.js"
        strategy="afterInteractive"
        onLoad={() => {
          console.log('[CheckoutForm] Razorpay SDK loaded');
          setIsRazorpayReady(true);
        }}
        onError={() => {
          console.error('[CheckoutForm] Razorpay SDK failed to load');
        }}
      />

      {/* Functional Loading Overlay */}
      <AnimatePresence>
        {loading && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[9999] flex flex-col items-center justify-center p-6 text-center overscroll-contain"
          >
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              className="bg-white rounded-3xl p-8 max-w-xs w-full shadow-2xl"
            >
              <Loader2 className="animate-spin text-primary mx-auto mb-4" size={48} />
              <h3 className="text-xl font-black text-gray-900 mb-2 uppercase tracking-tight">Securing Order</h3>
              <p className="text-gray-500 text-sm font-bold uppercase tracking-widest leading-tight">
                Please do not refresh or close this window…
              </p>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </form>

    {/* Rendered outside the form so Enter inside the sheet cannot submit checkout */}
    <AddAddressSheet
      tenantId={tenantId}
      open={sheetOpen}
      onClose={() => setSheetOpen(false)}
      restoCoords={restoCoords}
      feeConfig={feeConfig}
      initialLocation={sheetInitialLocation}
      onLocationChange={handleLocationChange}
      onAddressesChange={setSavedAddresses}
    />

    {priceConfirm && (
      <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50" role="dialog" aria-modal="true">
        <div className="bg-white rounded-xl p-6 max-w-sm mx-4 shadow-2xl">
          <div className="flex items-center gap-2 text-amber-600 mb-2"><AlertTriangle size={20} /><span className="font-bold">Price updated</span></div>
          <p className="text-sm text-gray-600 mb-4">Your total changed from ₹{priceConfirm.displayed} to ₹{priceConfirm.server} (menu or delivery fee updated). Continue at the updated price?</p>
          <div className="flex gap-2 justify-end">
            <button type="button" data-testid="price-cancel" className="px-4 py-2 rounded-lg text-sm font-semibold text-gray-600" onClick={handlePriceDismiss}>Cancel</button>
            <button type="button" data-testid="price-confirm" className="px-4 py-2 rounded-lg bg-red-600 text-white font-bold" onClick={handlePriceConsent}>{priceConfirm.cod ? 'Continue' : 'Pay'} ₹{priceConfirm.server}</button>
          </div>
        </div>
      </div>
    )}
    </>
  );
}
