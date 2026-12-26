"use client";

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { ArrowLeft, ShoppingBag } from 'lucide-react';
import CheckoutForm from '@/components/CheckoutForm';
import CheckoutSummary from '@/components/CheckoutSummary';
import LicenseLock from '@/components/LicenseLock';
import { getPublicLicenseState } from '@/app/actions/licenseActions';

export default function CheckoutPageClient({
  tenantId,
  restoCoords,
  feeConfig,
}: {
  tenantId: string | null;
  restoCoords: { lat: number; lng: number } | null;
  feeConfig: import('@/lib/deliveryFee').DeliveryFeeConfig | null;
}) {
  const [locked, setLocked] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getPublicLicenseState().then((d) => {
      if (!cancelled) setLocked(d.locked);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (locked) return <LicenseLock />;

  return (
    <div className="customer-type min-h-screen bg-gray-50 pb-20">
      <header className="bg-white border-b px-6 py-6 sticky top-0 z-20 backdrop-blur-md bg-white/80">
        <div className="max-w-2xl mx-auto flex items-center gap-4">
          <Link
            href="/"
            className="p-2 hover:bg-gray-100 rounded-full transition-colors"
          >
            <ArrowLeft size={24} />
          </Link>
          <div>
            <h1 className="font-heading text-2xl font-bold text-gray-900">Checkout</h1>
            <p className="text-xs font-bold text-primary uppercase tracking-widest">Order Details</p>
          </div>
        </div>
      </header>

      <main className="max-w-2xl mx-auto p-6 space-y-8">
        <section>
          <div className="flex items-center gap-2 mb-4">
            <ShoppingBag className="text-gray-400" size={18} />
            <h2 className="text-sm font-bold uppercase tracking-widest text-gray-500">Your Order</h2>
          </div>
          <CheckoutSummary />
        </section>

        <section>
          <CheckoutForm key={tenantId} tenantId={tenantId} restoCoords={restoCoords} feeConfig={feeConfig} />
        </section>
      </main>

      <footer className="max-w-2xl mx-auto flex gap-4 px-6 pb-6 text-xs font-medium text-gray-500">
        <Link href="/terms" className="hover:text-gray-900">Terms</Link>
        <Link href="/privacy" className="hover:text-gray-900">Privacy</Link>
      </footer>
    </div>
  );
}
