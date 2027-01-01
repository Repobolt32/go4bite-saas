'use client';

import { useState } from 'react';
import { Undo2, Navigation, CheckCircle } from 'lucide-react';
import { buildGoogleMapsDirUrl } from '@/lib/navigation';
import { verifyReturnHandbackOtp } from '@/app/actions/returnOtpActions';
import RiderCustomerUnavailableCaseCard from './RiderCustomerUnavailableCaseCard';

interface ReturnToRestaurantCardProps {
  orderId: string;
  friendlyId?: string | null;
  customerName?: string | null;
  customerPhone?: string | null;
  deliveryAddress?: string | null;
  cancelledBy?: string | null;
  cancelReason?: string | null;
  restoLat: number | null;
  restoLng: number | null;
  sessionToken: string;
  onVerified?: () => void;
}

/**
 * Part C: shown to the rider after the customer cancels post-pickup. Directs
 * them back to the restaurant to hand the food back.
 */
export default function ReturnToRestaurantCard({
  orderId,
  friendlyId,
  customerName,
  customerPhone,
  deliveryAddress,
  cancelledBy,
  cancelReason,
  restoLat,
  restoLng,
  sessionToken,
  onVerified,
}: ReturnToRestaurantCardProps) {
  const hasCoords =
    restoLat != null && restoLng != null && Number.isFinite(restoLat) && Number.isFinite(restoLng);
  const href = hasCoords ? buildGoogleMapsDirUrl({ lat: restoLat, lng: restoLng }) : '#';

  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await verifyReturnHandbackOtp(sessionToken, orderId, code.trim());
      if (res.success) {
        setDone(true);
        onVerified?.();
      } else setError(res.error || 'Verification failed');
    } catch {
      setError('Network error — try again');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-[#2C2C2C] border border-[#E23744]/40 rounded-2xl p-6 mb-4">
      <div className="flex items-center gap-4 mb-4">
        <div className="w-12 h-12 bg-[#E23744]/15 rounded-2xl flex items-center justify-center text-[#E23744]">
          <Undo2 size={24} />
        </div>
        <div>
          <h4 className="text-sm font-semibold tracking-wide text-white">Return to restaurant</h4>
          <p className="text-xs font-medium text-[#9C9C9C] tracking-wide mt-0.5">
            {cancelledBy === 'customer_unreachable' || cancelReason === 'customer_unavailable'
              ? 'Customer unavailable — hand the food back.'
              : 'Order cancelled after pickup — hand the food back.'}
          </p>
        </div>
      </div>

      {(friendlyId || customerName || customerPhone || deliveryAddress) && (
        <div
          data-testid={`return-customer-info-${orderId}`}
          className="mb-4 rounded-xl bg-[#252525] border border-[#363636] p-3 space-y-1 text-xs"
        >
          {friendlyId && (
            <p className="text-[#9C9C9C] font-medium">Order #{friendlyId}</p>
          )}
          {customerName && <p className="text-white font-semibold">{customerName}</p>}
          {customerPhone && (
            <a
              href={`tel:${customerPhone}`}
              data-testid={`return-customer-phone-${orderId}`}
              className="text-[#3AB757] font-bold hover:underline"
            >
              {customerPhone}
            </a>
          )}
          {deliveryAddress && (
            <p className="text-[#9C9C9C] leading-relaxed">{deliveryAddress}</p>
          )}
        </div>
      )}
      {(cancelledBy === 'customer_unreachable' || cancelReason === 'customer_unavailable') && (
        <RiderCustomerUnavailableCaseCard orderId={orderId} sessionToken={sessionToken} />
      )}

      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        data-testid={`return-nav-${orderId}`}
        className="w-full py-4 bg-[#252525] border border-[#363636] hover:bg-[#2C2C2C] text-white rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2 transition-colors"
      >
        <Navigation size={16} /> Navigate to restaurant
      </a>

      <div className="mt-4">
        {done ? (
          <p
            data-testid={`return-otp-done-${orderId}`}
            className="text-sm font-semibold text-[#3AB757] text-center py-3 bg-[#3AB757]/10 border border-[#3AB757]/20 rounded-xl"
          >
            Handback recorded — waiting for restaurant confirmation
          </p>
        ) : (
          <div className="space-y-3">
            <input
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 10))}
              placeholder="Enter handback code"
              aria-label="Handback code"
              maxLength={10}
              data-testid={`return-otp-input-${orderId}`}
              className="w-full py-4 px-4 bg-[#1C1C1C] border border-[#363636] rounded-xl text-white text-center text-2xl tracking-[0.3em] outline-none focus:border-[#3AB757] placeholder:text-[#696969] placeholder:text-base placeholder:tracking-normal"
            />
            {error && <p className="text-xs text-[#E23744] text-center">{error}</p>}
            <button
              onClick={submit}
              disabled={busy}
              data-testid={`return-otp-submit-${orderId}`}
              className="w-full py-4 bg-[#3AB757] hover:bg-[#2b9241] text-white rounded-xl font-semibold uppercase tracking-wider text-xs flex items-center justify-center gap-2 transition-all disabled:opacity-50"
            >
              {busy ? (
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
              ) : (
                <>
                  <CheckCircle size={16} /> Verify handback
                </>
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
