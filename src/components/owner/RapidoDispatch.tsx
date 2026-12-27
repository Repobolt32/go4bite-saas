'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Bike, Check, Clock, MessageCircle, Send, Truck, X } from 'lucide-react';
import { createRapidoDropUrl } from '@/app/actions/rapidoDropActions';
import { restaurant } from '../../../config/restaurant';

export interface RapidoDispatchProps {
  orderId: string;
  friendlyId: string | null;
  customerName: string;
  customerPhone: string;
  deliveryAddress: string;
  lat: number | null;
  lng: number | null;
  totalAmount: number;
  orderStatus?: string;
  riderId?: string | null;
  isRapidoBooked?: boolean;
  updating?: boolean;
  onBookRapido?: (orderId: string) => Promise<{ success: boolean; error?: string }>;
  onUnbookRapido?: (orderId: string) => Promise<{ success: boolean; error?: string }>;
  onDispatch?: (orderId: string) => Promise<void> | void;
}

export function buildMapsUrl(lat: number, lng: number): string {
  return `https://maps.google.com/?q=${lat},${lng}`;
}

export function buildCustomerWaUrl(phone: string, name: string): string {
  const text = encodeURIComponent(
    `Hi ${name}! 🍱 Your ${restaurant.name} order is confirmed and on its way. We'll send you the delivery tracking link shortly!`
  );
  return `https://wa.me/91${phone}?text=${text}`;
}

export function buildSelfWaUrl(
  ownerPhone: string,
  friendlyId: string,
  customerName: string,
  customerPhone: string,
  address: string,
  lat: number | null,
  lng: number | null,
  amount: number
): string {
  const coordsLine = lat != null && lng != null ? `\n📍 ${lat.toFixed(5)}, ${lng.toFixed(5)}` : '';
  const mapsLine = lat != null && lng != null ? `\nMaps: ${buildMapsUrl(lat, lng)}` : '';
  const text = encodeURIComponent(
    `RAPIDO DROP 📦\nOrder: ${friendlyId} | ₹${amount} COD\nCustomer: ${customerName} | ${customerPhone}\nAddress: ${address}${coordsLine}${mapsLine}`
  );
  return `https://wa.me/${ownerPhone}?text=${text}`;
}

export function buildTrackingWaUrl(phone: string, name: string, trackingLink: string): string {
  const text = encodeURIComponent(
    `Hi ${name}! 🛵 Your ${restaurant.name} order is on the way.\nTrack here: ${trackingLink}`
  );
  return `https://wa.me/91${phone}?text=${text}`;
}

function formatCountdown(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

interface RapidoPanelProps {
  orderId: string;
  eligible: boolean;
  orderStatus: string;
  isRapidoBooked: boolean;
  busy: boolean;
  actionError: string | null;
  onBook: () => void;
  onUnbook: () => void;
  onDispatch: () => void;
  canBook: boolean;
  canUnbook: boolean;
  canDispatchHandler: boolean;
  customerWaUrl: string;
  selfWaUrl: string;
  customerName: string;
  customerPhone: string;
  onClose: () => void;
}

function RapidoPanel({
  orderId,
  eligible,
  orderStatus,
  isRapidoBooked,
  busy,
  actionError,
  onBook,
  onUnbook,
  onDispatch,
  canBook,
  canUnbook,
  canDispatchHandler,
  customerWaUrl,
  selfWaUrl,
  customerName,
  customerPhone,
  onClose,
}: RapidoPanelProps) {
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [mintError, setMintError] = useState<string | null>(null);
  const [mintTick, setMintTick] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [trackingLink, setTrackingLink] = useState('');
  const [showTracking, setShowTracking] = useState(false);

  useEffect(() => {
    if (!eligible) return;
    let active = true;
    setStatus('loading');
    setMintError(null);
    setQrDataUrl(null);
    setExpiresAt(null);
    setNow(Date.now());

    const mint = async () => {
      try {
        const res = await createRapidoDropUrl(orderId);
        if (!active) return;
        if (!res.success || !res.data?.url) {
          setStatus('error');
          setMintError(res.error || 'Could not create the Rapido drop link.');
          return;
        }
        setExpiresAt(res.data.expiresAt ?? null);
        const qr = await QRCode.toDataURL(res.data.url, {
          margin: 1,
          width: 220,
          errorCorrectionLevel: 'M',
        });
        if (!active) return;
        setQrDataUrl(qr);
        setNow(Date.now());
        setStatus('ready');
      } catch {
        if (!active) return;
        setStatus('error');
        setMintError('Could not create the Rapido drop link.');
      }
    };

    void mint();
    return () => {
      active = false;
    };
  }, [eligible, orderId, mintTick]);

  useEffect(() => {
    if (!expiresAt) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [expiresAt]);

  const expiresMs = expiresAt ? new Date(expiresAt).getTime() : NaN;
  const isExpired = Number.isFinite(expiresMs) && now >= expiresMs;
  const remainingSeconds = Number.isFinite(expiresMs)
    ? Math.max(0, Math.ceil((expiresMs - now) / 1000))
    : null;
  const isReady = orderStatus === 'ready';
  const showUnbook = eligible && isRapidoBooked && canUnbook;
  const trimmedTrackingLink = trackingLink.trim();
  const trackingWaUrl = trimmedTrackingLink
    ? buildTrackingWaUrl(customerPhone, customerName, trimmedTrackingLink)
    : '';

  return (
    <div
      data-testid="rapido-panel"
      className="w-full rounded-2xl border border-orange-200 bg-orange-50/60 p-4 space-y-3 text-slate-800"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-[11px] font-semibold text-orange-800 flex items-center gap-1.5">
          <Bike size={13} className="shrink-0" />
          Rapido Drop &amp; Dispatch
        </p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close Rapido panel"
          className="text-orange-500 hover:text-orange-700"
        >
          <X size={14} />
        </button>
      </div>

      {!eligible ? (
        <p className="text-xs font-medium text-slate-600" data-testid="rapido-ineligible-reason">
          Drop link is only available for preparing or ready orders with no rider assigned.
        </p>
      ) : status === 'loading' ? (
        <p role="status" className="text-xs font-medium text-slate-600">
          Generating drop page QR...
        </p>
      ) : status === 'error' ? (
        <div className="space-y-2 rounded-xl border border-red-200 bg-red-50 p-3" data-testid="rapido-mint-error">
          <p className="text-xs font-semibold text-red-700">
            {mintError || 'Could not create the Rapido drop link.'}
          </p>
          <button
            type="button"
            onClick={() => setMintTick((n) => n + 1)}
            className="px-3 py-1.5 rounded-lg border border-red-200 bg-white text-slate-800 hover:bg-slate-50 text-xs font-semibold"
          >
            Retry
          </button>
        </div>
      ) : isExpired ? (
        <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-3" data-testid="rapido-qr-expired">
          <p className="text-xs font-semibold text-slate-800">
            This drop link has expired.
          </p>
          <button
            type="button"
            onClick={() => setMintTick((n) => n + 1)}
            className="px-3 py-1.5 rounded-lg border border-orange-300 bg-white text-orange-800 hover:bg-orange-50 text-xs font-semibold"
          >
            New QR
          </button>
        </div>
      ) : (
        <div className="flex flex-col sm:flex-row items-start gap-3">
          {qrDataUrl && (
            <div className="space-y-1.5 shrink-0">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={qrDataUrl}
                alt="Rapido Drop Page QR"
                data-testid="rapido-drop-qr"
                className="h-36 w-36 rounded-xl border border-orange-200 bg-white p-1"
              />
              {remainingSeconds !== null && (
                <p
                  data-testid="rapido-qr-expiry"
                  className="text-[11px] font-semibold tabular-nums text-slate-600 flex items-center justify-center gap-1"
                >
                  <Clock size={11} className="shrink-0" aria-hidden="true" />
                  Expires in {formatCountdown(remainingSeconds)}
                </p>
              )}
            </div>
          )}
          <div className="flex-1 space-y-2.5 min-w-0">
            {!isRapidoBooked ? (
              <>
                <button
                  type="button"
                  disabled={busy || !canBook}
                  onClick={onBook}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 rounded-xl border border-orange-300 bg-orange-500 hover:bg-orange-600 text-white text-xs font-bold shadow-sm transition-colors disabled:opacity-50"
                >
                  Book
                </button>
                <p className="text-[11px] leading-relaxed text-slate-600">
                  Scan QR on phone to copy drop details, book in Rapido, then tap Book.
                </p>
              </>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    data-testid="rapido-booked-badge"
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800"
                  >
                    <Check size={13} className="shrink-0" aria-hidden="true" />
                    Booked
                  </span>
                </div>
                <div className="space-y-1">
                  <button
                    type="button"
                    disabled={busy || !isReady || !canDispatchHandler}
                    onClick={onDispatch}
                    className="inline-flex items-center justify-center gap-1.5 min-h-[40px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    <Truck size={13} className="shrink-0" />
                    Dispatched
                  </button>
                  {!isReady && (
                    <p className="text-[11px] font-medium text-slate-500">
                      Mark Food Ready first
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {actionError && (
        <p
          role="alert"
          data-testid="rapido-control-error"
          className="text-[11px] font-semibold text-red-700"
        >
          {actionError}
        </p>
      )}

      {showUnbook && (
        <div className="flex justify-end pt-1 border-t border-orange-200/70">
          <button
            type="button"
            disabled={busy}
            onClick={onUnbook}
            className="text-[11px] font-semibold text-orange-700 hover:text-orange-900 underline underline-offset-2 disabled:opacity-50"
          >
            Unbook
          </button>
        </div>
      )}

      {/* Preserved WhatsApp dispatch tools */}
      <div className="pt-2 border-t border-orange-200/70 space-y-2.5">
        <div className="flex gap-2">
          <a
            href={customerWaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 bg-green-500 hover:bg-green-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide transition-colors"
          >
            <MessageCircle size={12} />
            Msg Customer
          </a>

          <a
            href={selfWaUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 bg-orange-500 hover:bg-orange-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide transition-colors"
          >
            <Bike size={12} />
            Get Address
          </a>
        </div>

        {!showTracking ? (
          <button
            type="button"
            onClick={() => setShowTracking(true)}
            className="w-full text-[10px] font-semibold text-orange-700 underline underline-offset-2 text-left"
          >
            + Paste Rapido tracking link to send customer
          </button>
        ) : (
          <div className="space-y-2">
            <div className="flex gap-2 items-center">
              <input
                type="url"
                placeholder="Paste Rapido tracking link..."
                value={trackingLink}
                onChange={(e) => setTrackingLink(e.target.value)}
                className="flex-1 px-3 py-2 text-[10px] rounded-xl border border-orange-200 bg-white focus:outline-none focus:border-orange-400 font-bold"
              />
              <button
                type="button"
                onClick={() => {
                  setShowTracking(false);
                  setTrackingLink('');
                }}
                className="text-orange-400 hover:text-orange-600"
                aria-label="Close tracking input"
              >
                <X size={14} />
              </button>
            </div>
            {trimmedTrackingLink && (
              <a
                href={trackingWaUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full flex items-center justify-center gap-1.5 px-3 py-2 bg-green-500 hover:bg-green-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide transition-colors"
              >
                <Send size={12} />
                Send Tracking to Customer
              </a>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export default function RapidoDispatch({
  orderId,
  friendlyId,
  customerName,
  customerPhone,
  deliveryAddress,
  lat,
  lng,
  totalAmount,
  orderStatus = 'confirmed',
  riderId = null,
  isRapidoBooked = false,
  updating = false,
  onBookRapido,
  onUnbookRapido,
  onDispatch,
}: RapidoDispatchProps) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState<'book' | 'unbook' | 'dispatch' | null>(null);
  const [controlError, setControlError] = useState<string | null>(null);

  const ownerPhone = process.env.NEXT_PUBLIC_OWNER_WA_NUMBER ?? '';
  const displayId = friendlyId ?? 'Order';

  const customerWaUrl = buildCustomerWaUrl(customerPhone, customerName);
  const selfWaUrl = buildSelfWaUrl(
    ownerPhone,
    displayId,
    customerName,
    customerPhone,
    deliveryAddress,
    lat,
    lng,
    totalAmount
  );

  const eligible =
    (orderStatus === 'preparing' || orderStatus === 'ready') && !riderId;
  const busy = updating || actionBusy !== null;

  const handleBook = async () => {
    if (!onBookRapido || busy) return;
    setActionBusy('book');
    setControlError(null);
    try {
      const res = await onBookRapido(orderId);
      if (!res.success) {
        setControlError(res.error || 'Failed to book Rapido');
        return;
      }
    } catch {
      setControlError('Failed to book Rapido');
    } finally {
      setActionBusy(null);
    }
  };

  const handleUnbook = async () => {
    if (!onUnbookRapido || busy) return;
    setActionBusy('unbook');
    setControlError(null);
    try {
      const res = await onUnbookRapido(orderId);
      if (!res.success) {
        setControlError(res.error || 'Failed to unbook Rapido');
        return;
      }
      setPanelOpen(false);
    } catch {
      setControlError('Failed to unbook Rapido');
    } finally {
      setActionBusy(null);
    }
  };

  const handleDispatch = async () => {
    if (!onDispatch || busy || orderStatus !== 'ready') return;
    setActionBusy('dispatch');
    setControlError(null);
    try {
      await Promise.resolve(onDispatch(orderId));
    } catch {
      setControlError('Failed to dispatch order');
    } finally {
      setActionBusy(null);
    }
  };

  const togglePanel = () => {
    setControlError(null);
    setPanelOpen((prev) => !prev);
  };

  return (
    <div
      className="space-y-2 min-w-0 w-full"
      data-testid={eligible ? 'rapido-control' : 'rapido-tools'}
    >
      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={togglePanel}
          aria-expanded={panelOpen}
          aria-label={eligible ? undefined : 'Open Rapido panel'}
          className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-full border text-[10px] font-semibold uppercase tracking-wide transition-colors ${
            eligible && isRapidoBooked
              ? 'border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800'
              : 'border-orange-300 bg-orange-50 hover:bg-orange-100 text-orange-700'
          }`}
        >
          <Bike size={13} className="shrink-0" />
          {eligible && isRapidoBooked ? 'Booked' : 'Rapido'}
        </button>
      </div>

      {panelOpen && (
        <RapidoPanel
          orderId={orderId}
          eligible={eligible}
          orderStatus={orderStatus}
          isRapidoBooked={isRapidoBooked}
          busy={busy}
          actionError={controlError}
          onBook={() => void handleBook()}
          onUnbook={() => void handleUnbook()}
          onDispatch={() => void handleDispatch()}
          canBook={!!onBookRapido}
          canUnbook={!!onUnbookRapido}
          canDispatchHandler={!!onDispatch}
          customerWaUrl={customerWaUrl}
          selfWaUrl={selfWaUrl}
          customerName={customerName}
          customerPhone={customerPhone}
          onClose={() => setPanelOpen(false)}
        />
      )}
    </div>
  );
}
