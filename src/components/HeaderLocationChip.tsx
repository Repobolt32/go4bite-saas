"use client";

import { useCallback, useEffect, useState } from 'react';
import { MapPin } from 'lucide-react';
import AddAddressSheet, { type DeliveryLocationState } from '@/components/AddAddressSheet';
import { readAddressBook, type SavedAddress } from '@/lib/addressBook';
import { readCustomerCache, saveSelectedDeliveryLocation } from '@/lib/customerCache';
import { isValidDeliveryAddress } from '@/lib/deliveryAddress';
import {
  calculateDeliveryFee,
  DEFAULT_DELIVERY_FEE_CONFIG,
  type DeliveryFeeConfig,
} from '@/lib/deliveryFee';

interface ChipSelection {
  address: string;
  lat: number;
  lng: number;
  selectedAddressId: string | null;
}

export interface HeaderLocationChipProps {
  tenantId: string | null;
  variant?: 'dark' | 'light';
  restoCoords?: { lat: number; lng: number } | null;
  feeConfig?: DeliveryFeeConfig | null;
}

/**
 * Compact header button showing the customer's active delivery label/address
 * for the current tenant and opening the shared AddAddressSheet on tap.
 */
export default function HeaderLocationChip({
  tenantId,
  variant = 'dark',
  restoCoords,
  feeConfig,
}: HeaderLocationChipProps) {
  const isDark = variant === 'dark';
  const [sheetOpen, setSheetOpen] = useState(false);
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [selection, setSelection] = useState<ChipSelection | null>(null);

  useEffect(() => {
    setSheetOpen(false);
    if (!tenantId) {
      setSavedAddresses([]);
      setSelection(null);
      return;
    }

    const book = readAddressBook(tenantId);
    setSavedAddresses(book);
    const cached = readCustomerCache(tenantId);
    const cachedAddress =
      cached && isValidDeliveryAddress(cached.address) ? cached.address.trim() : null;
    const cachedLat =
      cached && cachedAddress !== null && cached.lat !== null && cached.lng !== null
        ? cached.lat
        : null;
    const cachedLng =
      cached && cachedAddress !== null && cached.lat !== null && cached.lng !== null
        ? cached.lng
        : null;
    const matched =
      cachedLat !== null && cachedLng !== null
        ? book.find((a) => a.lat === cachedLat && a.lng === cachedLng) ?? null
        : null;
    const latest =
      book.length > 0
        ? book.reduce((newest, a) => (a.savedAt >= newest.savedAt ? a : newest))
        : null;
    const defaultEntry = matched ?? latest;

    if (defaultEntry) {
      setSelection({
        address: defaultEntry.address,
        lat: defaultEntry.lat,
        lng: defaultEntry.lng,
        selectedAddressId: defaultEntry.id,
      });
    } else if (cachedAddress !== null && cachedLat !== null && cachedLng !== null) {
      setSelection({
        address: cachedAddress,
        lat: cachedLat,
        lng: cachedLng,
        selectedAddressId: null,
      });
    } else {
      setSelection(null);
    }
  }, [tenantId]);

  const handleLocationChange = useCallback(
    (next: DeliveryLocationState) => {
      if (!tenantId || !next.confirmed || next.lat === null || next.lng === null) return;
      if (!isValidDeliveryAddress(next.address)) return;
      const address = next.address.trim();
      setSelection({
        address,
        lat: next.lat,
        lng: next.lng,
        selectedAddressId: next.selectedAddressId,
      });
      saveSelectedDeliveryLocation(tenantId, { address, lat: next.lat, lng: next.lng });
    },
    [tenantId],
  );

  if (!tenantId) return null;

  const feeCfg = feeConfig ?? DEFAULT_DELIVERY_FEE_CONFIG;
  const savedEntry =
    selection && selection.selectedAddressId
      ? savedAddresses.find((a) => a.id === selection.selectedAddressId) ?? null
      : selection
        ? savedAddresses.find((a) => a.lat === selection.lat && a.lng === selection.lng) ?? null
        : null;
  const label = savedEntry
    ? `Delivery at ${savedEntry.label}`
    : selection?.address
      ? `Delivery at ${selection.address}`
      : 'Choose location';

  const initialLocation: DeliveryLocationState = {
    address: selection?.address ?? '',
    lat: selection?.lat ?? null,
    lng: selection?.lng ?? null,
    deliveryFee: savedEntry ? calculateDeliveryFee(savedEntry.distanceKm, feeCfg) : 0,
    confirmed: selection !== null,
    selectedAddressId: savedEntry?.id ?? selection?.selectedAddressId ?? null,
    status: { type: 'info', message: '' },
  };

  return (
    <>
      <button
        type="button"
        data-testid="header-location-chip"
        aria-haspopup="dialog"
        aria-expanded={sheetOpen}
        onClick={() => setSheetOpen(true)}
        className={`inline-flex max-w-full items-center gap-1.5 rounded-sm bg-transparent p-0 text-left text-xs font-bold transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current sm:text-sm ${
          isDark ? 'text-white' : 'text-gray-900'
        }`}
      >
        <MapPin size={14} className="shrink-0" aria-hidden="true" />
        <span className="truncate">{label}</span>
      </button>

      <AddAddressSheet
        key={tenantId}
        tenantId={tenantId}
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        restoCoords={restoCoords}
        feeConfig={feeConfig}
        initialLocation={initialLocation}
        onLocationChange={handleLocationChange}
        onAddressesChange={setSavedAddresses}
      />
    </>
  );
}
