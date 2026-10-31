'use client';

import { useState } from 'react';
import { Bike, MessageCircle, Send, X } from 'lucide-react';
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

export default function RapidoDispatch({
  friendlyId,
  customerName,
  customerPhone,
  deliveryAddress,
  lat,
  lng,
  totalAmount,
}: RapidoDispatchProps) {
  const [open, setOpen] = useState(false);
  const [trackingLink, setTrackingLink] = useState('');
  const [showTracking, setShowTracking] = useState(false);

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
  const trimmedTrackingLink = trackingLink.trim();
  const trackingWaUrl = trimmedTrackingLink
    ? buildTrackingWaUrl(customerPhone, customerName, trimmedTrackingLink)
    : '';

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={false}
        aria-label="Open Rapido WhatsApp tools"
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-orange-200 bg-orange-50 hover:bg-orange-100 text-orange-700 text-[9px] font-semibold uppercase tracking-wide transition-colors"
      >
        <Bike size={13} className="shrink-0" />
        Rapido
      </button>
    );
  }

  return (
    <div className="rounded-2xl border border-orange-200 bg-orange-50 p-4 space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-[11px] font-semibold text-orange-800 flex items-center gap-1.5">
          <Bike size={13} className="shrink-0" />
          Rapido WhatsApp tools — display only
        </p>
        <button
          type="button"
          onClick={() => setOpen(false)}
          aria-label="Close Rapido tools"
          className="text-orange-400 hover:text-orange-600"
        >
          <X size={14} />
        </button>
      </div>

      <div className="flex gap-2">
        {/* Button 1: Thank-you WA to customer */}
        <a
          href={customerWaUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 bg-green-500 hover:bg-green-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide transition-colors"
        >
          <MessageCircle size={12} />
          Msg Customer
        </a>

        {/* Button 2: Address to self WA */}
        <a
          href={selfWaUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 bg-orange-500 hover:bg-orange-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide transition-colors"
        >
          <Bike size={12} />
          Get Address
        </a>
      </div>

      {/* Tracking link section */}
      {!showTracking ? (
        <button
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
              onChange={e => setTrackingLink(e.target.value)}
              className="flex-1 px-3 py-2 text-[10px] rounded-xl border border-orange-200 bg-white focus:outline-none focus:border-orange-400 font-bold"
            />
            <button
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
              className="w-full flex items-center justify-center gap-1.5 px-3 py-2.5 bg-green-500 hover:bg-green-600 text-white rounded-xl text-[10px] font-semibold uppercase tracking-wide transition-colors"
            >
              <Send size={12} />
              Send Tracking to Customer
            </a>
          )}
        </div>
      )}
    </div>
  );
}
