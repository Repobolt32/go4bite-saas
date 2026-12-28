"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Script from 'next/script';
import { MapPin, Navigation, X } from 'lucide-react';
import AddressPicker from '@/components/AddressPicker';
import { readAddressBook, removeAddress, upsertAddress, type SavedAddress } from '@/lib/addressBook';
import { isValidDeliveryAddress } from '@/lib/deliveryAddress';
import { calculateDeliveryFee, DEFAULT_DELIVERY_FEE_CONFIG, type DeliveryFeeConfig } from '@/lib/deliveryFee';
import { estimateRoadRoute } from '@/lib/batch';
import { getRestoCoordinates } from '@/lib/validation';
import { quoteDeliveryFee } from '@/app/actions/distanceActions';
import { logger } from '@/lib/logger';
// BUG-055 fix: store google.maps.MapsEventListener handle and call google.maps.event.removeListener(handle) or clearInstanceListeners on cleanup

export type LocationStatusType = 'success' | 'warning' | 'error' | 'info' | 'loading';

export interface LocationStatus {
  type: LocationStatusType;
  message: string;
}

export interface DeliveryLocationState {
  address: string;
  lat: number | null;
  lng: number | null;
  deliveryFee: number;
  confirmed: boolean;
  selectedAddressId: string | null;
  status: LocationStatus;
}

export interface AddAddressSheetProps {
  tenantId: string | null;
  open: boolean;
  onClose: () => void;
  restoCoords?: { lat: number; lng: number } | null;
  feeConfig?: DeliveryFeeConfig | null;
  initialLocation: DeliveryLocationState;
  onLocationChange: (next: DeliveryLocationState) => void;
  onAddressesChange?: (addresses: SavedAddress[]) => void;
}

function isFiniteCoordinate(value: number | null): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function locationStatusClasses(type: LocationStatusType): string {
  switch (type) {
    case 'success':
      return 'text-green-600';
    case 'error':
      return 'text-red-600';
    default:
      return 'text-amber-600';
  }
}

interface GoogleMapInstance {
  setCenter: (latLng: { lat: number; lng: number }) => void;
}

type MapsEventListener = { remove: () => void };

interface GoogleMarkerInstance {
  setPosition: (latLng: { lat: number; lng: number }) => void;
  addListener: (event: string, cb: () => void) => MapsEventListener;
  getPosition: () => { lat: () => number; lng: () => number } | null;
  setMap: (map: GoogleMapInstance | null) => void;
}

interface GoogleMapsNamespace {
  maps: {
    Map: new (el: HTMLElement, opt: Record<string, unknown>) => GoogleMapInstance;
    Marker: new (opt: Record<string, unknown>) => GoogleMarkerInstance;
    event?: {
      removeListener: (h: MapsEventListener) => void;
      clearInstanceListeners: (obj: unknown) => void;
    };
  };
}

function readGoogleMaps(): GoogleMapsNamespace | null {
  if (typeof window === 'undefined') return null;
  const g = (window as unknown as { google?: GoogleMapsNamespace }).google;
  return g && g.maps ? g : null;
}

export default function AddAddressSheet(props: AddAddressSheetProps) {
  const [hasOpened, setHasOpened] = useState(props.open);
  const [portalReady, setPortalReady] = useState(false);
  useEffect(() => {
    setPortalReady(true);
  }, []);
  useEffect(() => {
    if (props.open) setHasOpened(true);
  }, [props.open]);
  if (!props.open && !hasOpened) return null;
  if (!portalReady || typeof document === 'undefined') return null;
  return createPortal(<AddAddressSheetDialog {...props} />, document.body);
}

function AddAddressSheetDialog({
  tenantId,
  open,
  onClose,
  restoCoords,
  feeConfig,
  initialLocation,
  onLocationChange,
  onAddressesChange,
}: AddAddressSheetProps) {
  const feeCfg = feeConfig ?? DEFAULT_DELIVERY_FEE_CONFIG;
  const feeCfgRef = useRef(feeCfg);
  useEffect(() => {
    feeCfgRef.current = feeCfg;
  }, [feeCfg]);

  const tenantIdRef = useRef(tenantId);
  useEffect(() => {
    tenantIdRef.current = tenantId;
  }, [tenantId]);

  const restoCoordsRef = useRef(restoCoords);
  useEffect(() => {
    restoCoordsRef.current = restoCoords;
  }, [restoCoords]);

  const initialLocationRef = useRef(initialLocation);
  useEffect(() => {
    initialLocationRef.current = initialLocation;
  }, [initialLocation]);

  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const onLocationChangeRef = useRef(onLocationChange);
  useEffect(() => {
    onLocationChangeRef.current = onLocationChange;
  }, [onLocationChange]);

  const onAddressesChangeRef = useRef(onAddressesChange);
  useEffect(() => {
    onAddressesChangeRef.current = onAddressesChange;
  }, [onAddressesChange]);

  const dialogRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const sessionRef = useRef(0);
  const quoteRequestRef = useRef(0);
  const savingRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionRef.current += 1;
    };
  }, []);

  const isActiveSession = useCallback(
    (session: number) => mountedRef.current && openRef.current && sessionRef.current === session,
    [],
  );

  const beginQuoteRequest = useCallback(() => {
    quoteRequestRef.current += 1;
    return quoteRequestRef.current;
  }, []);

  const isLatestQuoteRequest = useCallback(
    (session: number, requestId: number) =>
      isActiveSession(session) && quoteRequestRef.current === requestId,
    [isActiveSession],
  );

  const [draft, setDraftState] = useState<DeliveryLocationState>(initialLocation);
  const draftRef = useRef(draft);
  const applyDraft = useCallback((patch: Partial<DeliveryLocationState>, notifyParent: boolean) => {
    const next = { ...draftRef.current, ...patch };
    draftRef.current = next;
    setDraftState(next);
    if (notifyParent) onLocationChangeRef.current(next);
  }, []);
  const setDraft = useCallback(
    (patch: Partial<DeliveryLocationState>) => applyDraft(patch, true),
    [applyDraft],
  );
  const setDraftLocal = useCallback(
    (patch: Partial<DeliveryLocationState>) => applyDraft(patch, false),
    [applyDraft],
  );

  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>(() => readAddressBook(tenantId));
  const [isLocating, setIsLocating] = useState(false);
  const [mapVisible, setMapVisible] = useState(false);
  const [mapEverOpened, setMapEverOpened] = useState(false);
  const [mapPreview, setMapPreview] = useState<{ lat: number; lng: number } | null>(null);
  const [isMapScriptLoaded, setIsMapScriptLoaded] = useState(
    () => readGoogleMaps() !== null,
  );
  const [mapLoadError, setMapLoadError] = useState<string | null>(null);
  const [saveLabel, setSaveLabel] = useState('');
  const [savingAddress, setSavingAddress] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const setSaving = useCallback((value: boolean) => {
    savingRef.current = value;
    setSavingAddress(value);
  }, []);

  const requestClose = useCallback(() => {
    if (savingRef.current) return;
    onCloseRef.current();
  }, []);

  const activateMap = useCallback(() => {
    setMapEverOpened(true);
    setMapVisible(true);
  }, []);

  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<GoogleMapInstance | null>(null);
  const markerInstanceRef = useRef<GoogleMarkerInstance | null>(null);
  const dragListenerRef = useRef<MapsEventListener | null>(null);

  // Start a fresh sheet session on every open: reset the draft from the parent's
  // current confirmed location, reload the tenant's address book, and invalidate
  // any async work from a previous session.
  useEffect(() => {
    openRef.current = open;
    sessionRef.current += 1;
    if (!open) return;
    const next = initialLocationRef.current;
    draftRef.current = next;
    setDraftState(next);
    setSavedAddresses(readAddressBook(tenantId));
    setSaveLabel('');
    setSaveError(null);
    setIsLocating(false);
    setMapPreview(null);
    setMapVisible(false);
    savingRef.current = false;
    setSavingAddress(false);
  }, [open, tenantId]);

  // Dialog accessibility: focus first control, trap Tab, close on Escape, restore focus.
  useEffect(() => {
    if (!open) return;
    const previousActive = document.activeElement as HTMLElement | null;
    const getFocusable = (): HTMLElement[] => {
      const root = dialogRef.current;
      if (!root) return [];
      return Array.from(
        root.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      );
    };
    const first = getFocusable()[0];
    (first ?? dialogRef.current)?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        requestClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const focusables = getFocusable();
      if (focusables.length === 0) {
        e.preventDefault();
        dialogRef.current?.focus();
        return;
      }
      const firstEl = focusables[0];
      const lastEl = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      const inside = active ? dialogRef.current?.contains(active) ?? false : false;
      if (e.shiftKey) {
        if (!inside || active === firstEl) {
          e.preventDefault();
          lastEl.focus();
        }
      } else if (!inside || active === lastEl) {
        e.preventDefault();
        firstEl.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      if (previousActive && typeof previousActive.focus === 'function') {
        previousActive.focus();
      }
    };
  }, [open, requestClose]);

  // Google's auth-failure hook surfaces a rejected key instead of an opaque overlay.
  useEffect(() => {
    const win = window as unknown as { gm_authFailure?: () => void };
    win.gm_authFailure = () => {
      console.error('[GoogleMap] gm_authFailure — API key rejected (invalid key, billing disabled, API not enabled, or referrer restriction).');
      setIsMapScriptLoaded(false);
      setMapLoadError('Map unavailable right now (configuration issue on our end). You can still drag the pin below once it loads, or place your order — our team has been notified.');
    };
    return () => {
      delete win.gm_authFailure;
    };
  }, []);

  type LocationDistanceResult =
    | { kind: 'ok'; distanceKm: number }
    | { kind: 'outside_area' }
    | { kind: 'unavailable' };

  const resolveLocationDistance = useCallback(async (lat: number, lng: number): Promise<LocationDistanceResult> => {
    try {
      const res = await quoteDeliveryFee(lat, lng);
      if (res.success) return { kind: 'ok', distanceKm: res.data.distanceKm };
      if (res.error === 'outside_delivery_area') return { kind: 'outside_area' };
    } catch (err) {
      console.error('[AddAddressSheet] server quote failed, falling back to estimate:', err);
    }
    try {
      const { lat: restoLat, lng: restoLng } = (restoCoordsRef.current ?? getRestoCoordinates());
      return {
        kind: 'ok',
        distanceKm: estimateRoadRoute({ lat: restoLat, lng: restoLng }, { lat, lng }).distanceKm,
      };
    } catch (err) {
      console.error('[AddAddressSheet] estimate fallback failed:', err);
      return { kind: 'unavailable' };
    }
  }, []);

  // Mount-once map init per sheet component; coordinate updates mutate the instances.
  useEffect(() => {
    if (!mapVisible || !mapRef.current) return;
    const center = isFiniteCoordinate(draft.lat) && isFiniteCoordinate(draft.lng)
      ? { lat: draft.lat, lng: draft.lng }
      : mapPreview;
    if (!center) return;
    if (mapInstanceRef.current) return;

    const google = readGoogleMaps();
    if (!google) {
      console.warn('Google Maps API not loaded yet.');
      return;
    }

    const latLng = { lat: center.lat, lng: center.lng };
    const map = new google.maps.Map(mapRef.current, {
      center: latLng,
      zoom: 16,
      disableDefaultUI: true,
      zoomControl: true,
    });
    mapInstanceRef.current = map;

    const marker = new google.maps.Marker({
      position: latLng,
      map,
      draggable: true,
      title: 'Drag me to adjust your exact location!',
    });
    markerInstanceRef.current = marker;

    const handle = marker.addListener('dragend', async () => {
      const session = sessionRef.current;
      if (!isActiveSession(session)) return;
      const newPos = marker.getPosition();
      if (!newPos) return;
      const newLat = newPos.lat();
      const newLng = newPos.lng();
      const requestId = beginQuoteRequest();
      setIsLocating(false);
      logger.log('[GoogleMap] Marker dragged');

      // Transient drag feedback stays local to the sheet so closing it while
      // the quote is in flight leaves the parent's confirmed location intact.
      setDraftLocal({
        lat: newLat,
        lng: newLng,
        selectedAddressId: null,
        confirmed: false,
        deliveryFee: 0,
        status: { type: 'loading', message: 'Calculating delivery fee for adjusted pin…' },
      });

      try {
        const { getAppSettings } = await import('@/app/actions/settingsActions');
        const settingsRes = await getAppSettings();
        if (!isLatestQuoteRequest(session, requestId)) return;
        const settings = settingsRes.data;
        const result = await resolveLocationDistance(newLat, newLng);
        if (!isLatestQuoteRequest(session, requestId)) return;

        if (result.kind === 'outside_area') {
          setMapPreview({ lat: newLat, lng: newLng });
          setDraft({
            lat: null,
            lng: null,
            selectedAddressId: null,
            confirmed: false,
            deliveryFee: 0,
            status: { type: 'error', message: "Sorry, we don't deliver in this area." },
          });
          return;
        }
        if (result.kind === 'unavailable') throw new Error('No distance source');
        const distance = result.distanceKm;
        const maxRadius = settings?.max_delivery_radius || 10;

        if (distance > maxRadius) {
          setMapPreview({ lat: newLat, lng: newLng });
          setDraft({
            lat: null,
            lng: null,
            selectedAddressId: null,
            confirmed: false,
            deliveryFee: 0,
            status: { type: 'error', message: `Sorry, we don't deliver in this area. (Distance: ${distance.toFixed(1)}km, Max: ${maxRadius}km)` },
          });
          return;
        }

        setDraft({
          lat: newLat,
          lng: newLng,
          selectedAddressId: null,
          confirmed: true,
          deliveryFee: calculateDeliveryFee(distance, feeCfgRef.current),
          status: { type: 'success', message: 'Location Verified & Fee Updated' },
        });
      } catch (err) {
        console.error('[GoogleMap] dragend error:', err);
        if (!isLatestQuoteRequest(session, requestId)) return;
        const msg = err instanceof Error ? err.message : 'Unknown error';
        setDraft({
          lat: newLat,
          lng: newLng,
          selectedAddressId: null,
          confirmed: false,
          deliveryFee: 0,
          status: { type: 'error', message: `Configuration Error: ${msg}` },
        });
      }
    });
    dragListenerRef.current = handle;
  }, [mapVisible, isMapScriptLoaded, draft.lat, draft.lng, mapPreview, resolveLocationDistance, setDraft, setDraftLocal, isActiveSession, beginQuoteRequest, isLatestQuoteRequest]);

  useEffect(() => {
    if (!mapVisible) return;
    const center = isFiniteCoordinate(draft.lat) && isFiniteCoordinate(draft.lng)
      ? { lat: draft.lat, lng: draft.lng }
      : mapPreview;
    if (!center) return;
    mapInstanceRef.current?.setCenter(center);
    markerInstanceRef.current?.setPosition(center);
  }, [mapVisible, draft.lat, draft.lng, mapPreview]);

  useEffect(() => {
    return () => {
      if (dragListenerRef.current) {
        try {
          const g = readGoogleMaps();
          if (g?.maps.event?.removeListener) {
            g.maps.event.removeListener(dragListenerRef.current);
          } else if (g?.maps.event?.clearInstanceListeners && markerInstanceRef.current) {
            g.maps.event.clearInstanceListeners(markerInstanceRef.current);
          } else {
            dragListenerRef.current.remove();
          }
        } catch {}
        dragListenerRef.current = null;
      }
      if (markerInstanceRef.current) {
        try { markerInstanceRef.current.setMap(null); } catch {}
        markerInstanceRef.current = null;
      }
      if (mapInstanceRef.current) {
        mapInstanceRef.current = null;
      }
    };
  }, []);

  const detectLocation = () => {
    if (isLocating) return;
    const session = sessionRef.current;
    if (!isActiveSession(session)) return;
    const requestId = beginQuoteRequest();
    setIsLocating(true);
    setDraftLocal({ status: { type: 'loading', message: 'Detecting...' } });

    const fallbackToRestaurant = () => {
      if (!isLatestQuoteRequest(session, requestId)) return;
      try {
        const { lat, lng } = (restoCoordsRef.current ?? getRestoCoordinates());
        setMapPreview({ lat, lng });
      } catch {
        // Preview unavailable; the empty container still invites a manual pin.
      }
      activateMap();
      setDraft({
        lat: null,
        lng: null,
        selectedAddressId: null,
        confirmed: false,
        deliveryFee: 0,
        status: { type: 'warning', message: 'Location blocked — drag the pin to your delivery address' },
      });
      setIsLocating(false);
    };

    const run = async () => {
      let settings: {
        delivery_enabled?: boolean | null;
        max_delivery_radius?: number | null;
      } | null = null;
      try {
        const { getAppSettings } = await import('@/app/actions/settingsActions');
        const settingsRes = await getAppSettings();
        settings = settingsRes.data ?? null;
      } catch (err) {
        console.error('[AddAddressSheet] settings load failed:', err);
      }
      if (!isLatestQuoteRequest(session, requestId)) return;

      if (settings && !settings.delivery_enabled) {
        setDraft({
          lat: null,
          lng: null,
          selectedAddressId: null,
          confirmed: false,
          deliveryFee: 0,
          status: { type: 'error', message: 'Currently online delivery is off.' },
        });
        setIsLocating(false);
        return;
      }

      if (typeof navigator === 'undefined' || typeof navigator.geolocation?.getCurrentPosition !== 'function') {
        fallbackToRestaurant();
        return;
      }

      const handleSuccess = async (position: GeolocationPosition) => {
        if (!isLatestQuoteRequest(session, requestId)) return;
        const resolutionRequestId = beginQuoteRequest();
        try {
          const userLat = position.coords.latitude;
          const userLng = position.coords.longitude;
          const result = await resolveLocationDistance(userLat, userLng);
          if (!isLatestQuoteRequest(session, resolutionRequestId)) return;
          if (result.kind === 'outside_area') {
            setDraft({
              lat: null,
              lng: null,
              selectedAddressId: null,
              confirmed: false,
              deliveryFee: 0,
              status: { type: 'error', message: "Sorry, we don't deliver in this area." },
            });
            setIsLocating(false);
            return;
          }
          if (result.kind === 'unavailable') {
            setDraft({
              lat: null,
              lng: null,
              selectedAddressId: null,
              confirmed: false,
              deliveryFee: 0,
              status: { type: 'error', message: 'Could not resolve this location — drag the pin to your delivery address.' },
            });
            setIsLocating(false);
            return;
          }
          const distance = result.distanceKm;
          const maxRadius = settings?.max_delivery_radius || 10;
          if (distance > maxRadius) {
            setDraft({
              lat: null,
              lng: null,
              selectedAddressId: null,
              confirmed: false,
              deliveryFee: 0,
              status: { type: 'error', message: `Sorry, we don't deliver in this area. (Distance: ${distance.toFixed(1)}km, Max: ${maxRadius}km)` },
            });
            setIsLocating(false);
            return;
          }

          const fee = calculateDeliveryFee(distance, feeCfgRef.current);
          activateMap();
          setDraft({
            lat: userLat,
            lng: userLng,
            selectedAddressId: null,
            confirmed: true,
            deliveryFee: fee,
            status: { type: 'success', message: 'Location Verified (In Range)' },
          });
          setIsLocating(false);
        } catch (innerErr) {
          console.error('[AddAddressSheet] geolocation resolution error:', innerErr);
          if (!isLatestQuoteRequest(session, resolutionRequestId)) return;
          const msg = innerErr instanceof Error ? innerErr.message : 'Unknown error';
          setDraft({ status: { type: 'error', message: `Configuration Error: ${msg}` } });
          setIsLocating(false);
        }
      };

      const tryGeolocation = (highAccuracy: boolean) => {
        navigator.geolocation.getCurrentPosition(
          (position) => { void handleSuccess(position); },
          (error) => {
            console.warn('[AddAddressSheet] Geolocation error:', error);
            if (!isLatestQuoteRequest(session, requestId)) return;
            if (highAccuracy) {
              setDraftLocal({ status: { type: 'loading', message: 'Detecting (IP fallback)...' } });
              tryGeolocation(false);
            } else {
              fallbackToRestaurant();
            }
          },
          { enableHighAccuracy: highAccuracy, timeout: 3500, maximumAge: 0 },
        );
      };

      try {
        tryGeolocation(true);
      } catch (err) {
        console.error('[AddAddressSheet] geolocation call failed:', err);
        fallbackToRestaurant();
      }
    };

    void run();
  };

  const handleAddressChange = (value: string) => {
    const current = draftRef.current;
    const selected = current.selectedAddressId
      ? savedAddresses.find((a) => a.id === current.selectedAddressId)
      : null;
    setDraft({
      address: value,
      selectedAddressId: selected && selected.address === value ? current.selectedAddressId : null,
    });
  };

  const handleSelectSaved = (entry: SavedAddress) => {
    setDraft({
      address: entry.address,
      lat: entry.lat,
      lng: entry.lng,
      deliveryFee: calculateDeliveryFee(entry.distanceKm, feeCfgRef.current),
      confirmed: true,
      selectedAddressId: entry.id,
      status: { type: 'info', message: 'Saved address selected — fee is exact' },
    });
    setSaveError(null);
    requestClose();
  };

  const handleRemoveSaved = (id: string) => {
    const next = removeAddress(tenantIdRef.current, id);
    setSavedAddresses(next);
    onAddressesChangeRef.current?.(next);
    if (draftRef.current.selectedAddressId === id) {
      setDraft({ selectedAddressId: null });
    }
  };

  const openMapPicker = () => {
    const current = draftRef.current;
    if (!isFiniteCoordinate(current.lat) || !isFiniteCoordinate(current.lng)) {
      try {
        const { lat, lng } = (restoCoordsRef.current ?? getRestoCoordinates());
        setMapPreview((prev) => prev ?? { lat, lng });
      } catch {
        // Unconfigured coordinates: the map still opens and reports the error.
      }
      if (!current.status.message) {
        setDraft({ status: { type: 'warning', message: 'Drag the pin to your exact delivery address to confirm it.' } });
      }
    }
    activateMap();
  };

  const handleSaveAddress = async () => {
    const current = draftRef.current;
    const activeTenantId = tenantIdRef.current;
    if (
      !activeTenantId ||
      !current.confirmed ||
      !isFiniteCoordinate(current.lat) ||
      !isFiniteCoordinate(current.lng) ||
      !isValidDeliveryAddress(current.address) ||
      !saveLabel.trim() ||
      savingRef.current
    ) return;
    const savedLat = current.lat;
    const savedLng = current.lng;
    const draftStillMatches = () => {
      const latest = draftRef.current;
      return (
        openRef.current &&
        tenantIdRef.current === activeTenantId &&
        latest.lat === savedLat &&
        latest.lng === savedLng &&
        latest.address === current.address &&
        latest.selectedAddressId === current.selectedAddressId &&
        latest.confirmed === current.confirmed
      );
    };
    setSaving(true);
    setSaveError(null);
    const result = await resolveLocationDistance(savedLat, savedLng);
    if (!mountedRef.current) return;
    if (!draftStillMatches()) {
      setSaving(false);
      return;
    }
    if (result.kind === 'outside_area') {
      setSaveError("Sorry, we don't deliver in this area.");
      setSaving(false);
      return;
    }
    if (result.kind === 'unavailable') {
      setSaveError('Could not reach pricing — try again.');
      setSaving(false);
      return;
    }
    const distanceKm = result.distanceKm;
    const entry = upsertAddress(activeTenantId, {
      label: saveLabel.trim(),
      address: current.address.trim(),
      lat: savedLat,
      lng: savedLng,
      distanceKm,
    });
    if (!entry) {
      setSaveError('Could not save this address.');
      setSaving(false);
      return;
    }
    const next = readAddressBook(activeTenantId);
    setSavedAddresses(next);
    onAddressesChangeRef.current?.(next);
    setDraft({
      address: entry.address,
      lat: entry.lat,
      lng: entry.lng,
      deliveryFee: calculateDeliveryFee(entry.distanceKm, feeCfgRef.current),
      confirmed: true,
      selectedAddressId: entry.id,
      status: { type: 'success', message: 'Address saved — future checkouts show the exact fee instantly' },
    });
    setSaveLabel('');
    setSaving(false);
    onCloseRef.current();
  };

  const canSave = Boolean(tenantId)
    && draft.confirmed
    && isFiniteCoordinate(draft.lat)
    && isFiniteCoordinate(draft.lng)
    && isValidDeliveryAddress(draft.address);

  return (
    <div
      className="fixed inset-0 z-[100] flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-[1px] p-0 sm:p-4"
      data-testid="address-sheet-backdrop"
      hidden={!open}
      aria-hidden={!open}
      style={open ? undefined : { display: 'none' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={dialogRef}
        role={open ? 'dialog' : undefined}
        aria-modal={open ? true : undefined}
        aria-labelledby={open ? 'add-address-sheet-title' : undefined}
        tabIndex={open ? -1 : undefined}
        data-testid="add-address-sheet"
        className="w-full max-w-full sm:max-w-lg max-h-[92dvh] sm:max-h-[85vh] overflow-y-auto overflow-x-hidden overscroll-contain rounded-t-3xl sm:rounded-3xl bg-white shadow-2xl outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        {open && (
          <>
            <header className="sticky top-0 z-10 flex items-center justify-between gap-3 px-4 py-4 sm:px-5 border-b border-slate-100 bg-white">
              <h2
                id="add-address-sheet-title"
                className="text-lg font-black text-gray-900 flex items-center gap-2 min-w-0"
              >
                <MapPin className="text-primary shrink-0" size={20} />
                Add Address
              </h2>
              <button
                type="button"
                data-testid="address-sheet-close"
                aria-label="Close"
                disabled={savingAddress}
                onClick={requestClose}
                className="p-2 rounded-full text-slate-500 hover:text-gray-900 hover:bg-gray-100 transition-colors shrink-0 disabled:opacity-50"
              >
                <X size={18} />
              </button>
            </header>

            <div className="px-4 py-5 sm:px-5 space-y-5">
              <button
                type="button"
                data-testid="use-current-location-btn"
                onClick={detectLocation}
                disabled={isLocating}
                className="w-full flex items-center justify-center gap-2 px-4 py-3 rounded-2xl border-2 border-primary/30 bg-primary/5 text-primary text-sm font-black transition-all active:scale-[0.99] disabled:opacity-50"
              >
                <Navigation size={16} className="shrink-0" />
                {isLocating ? 'Detecting...' : 'Use current location'}
              </button>

              {draft.status.message && (
                <p
                  role="status"
                  data-testid="location-status"
                  className={`text-xs font-bold break-words ${locationStatusClasses(draft.status.type)}`}
                >
                  {draft.status.message}
                </p>
              )}

              <AddressPicker
                view="cards-only"
                addresses={savedAddresses}
                selectedId={draft.selectedAddressId}
                onSelect={handleSelectSaved}
                onRemove={handleRemoveSaved}
                canSave={false}
                saving={false}
                saveError={null}
                label=""
                onLabelChange={() => {}}
                onSave={() => {}}
                deliveryFeeCalculator={(km) => calculateDeliveryFee(km, feeCfg)}
              />

              <div className="space-y-3">
                <div>
                  <label
                    htmlFor="delivery-address"
                    className="block text-[10px] font-black uppercase tracking-widest text-slate-500 mb-1.5"
                  >
                    Complete Delivery Address
                  </label>
                  <textarea
                    id="delivery-address"
                    name="address"
                    autoComplete="street-address"
                    rows={3}
                    maxLength={500}
                    placeholder="Complete Address (Flat No, Street, Landmark)"
                    value={draft.address}
                    onChange={(e) => handleAddressChange(e.target.value)}
                    className="w-full px-4 py-3 bg-gray-50 border-2 border-slate-100 rounded-2xl focus:ring-4 focus:ring-primary/10 focus:border-primary transition-all outline-none resize-none font-bold text-gray-900 break-words"
                  />
                </div>

                {!mapVisible && (
                  <button
                    type="button"
                    data-testid="open-map-picker"
                    aria-expanded={mapVisible}
                    aria-controls="delivery-map-picker"
                    onClick={openMapPicker}
                    className="w-full flex items-center justify-between gap-3 p-3.5 rounded-2xl border-2 border-slate-100 bg-gray-50/70 hover:border-slate-200 hover:bg-gray-50 transition-all text-left"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <span className="p-1.5 rounded-xl bg-white shadow-xs shrink-0">
                        <MapPin size={15} className="text-slate-500 shrink-0" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-sm font-extrabold text-gray-900 truncate">Pick on map</span>
                        <span className="block text-[10px] text-slate-600 font-medium truncate">
                          Drag the pin to your exact spot
                        </span>
                      </span>
                    </span>
                    <span className="text-[10px] font-black uppercase tracking-wider text-primary whitespace-nowrap">
                      Pick on map
                    </span>
                  </button>
                )}
              </div>
            </div>
          </>
        )}

        {/* The map canvas stays mounted after its first open so closing the sheet
            never destroys the Google Map instance. */}
        <div
          id="delivery-map-picker"
          data-testid="delivery-map-picker"
          className="min-w-0 px-4 pb-5 sm:px-5"
          style={open && mapVisible ? undefined : { display: 'none' }}
        >
          {open && mapVisible && (
            <>
              <p className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1.5">
                Drag the pin to adjust your exact location
              </p>
              {draft.lat !== null && (
                <input type="hidden" name="lat" value={draft.lat} />
              )}
              {draft.lng !== null && (
                <input type="hidden" name="lng" value={draft.lng} />
              )}
            </>
          )}
          {mapEverOpened && (
            <>
              <div
                key="delivery-map-canvas"
                ref={mapRef}
                data-testid="delivery-map"
                style={open && mapVisible && !mapLoadError ? undefined : { display: 'none' }}
                className="w-full h-48 sm:h-64 rounded-2xl border-2 border-slate-100 shadow-md"
              />
              {open && mapVisible && mapLoadError && (
                <div className="w-full p-4 bg-amber-50 border-2 border-amber-200 rounded-2xl text-amber-800 text-xs font-bold break-words">
                  {mapLoadError}
                </div>
              )}
            </>
          )}
        </div>

        {open && (
          <div className="px-4 pb-5 sm:px-5">
            <AddressPicker
              view="save-only"
              addresses={[]}
              selectedId={null}
              onSelect={() => {}}
              onRemove={() => {}}
              canSave={canSave}
              saving={savingAddress}
              saveError={saveError}
              label={saveLabel}
              onLabelChange={setSaveLabel}
              onSave={handleSaveAddress}
            />
          </div>
        )}

        {mapVisible && (
          <Script
            id="google-maps-js"
            src={`https://maps.googleapis.com/maps/api/js?key=${process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY || ''}`}
            strategy="afterInteractive"
            onLoad={() => {
              console.log('[GoogleMap] script loaded successfully');
              setIsMapScriptLoaded(true);
              setMapLoadError(null);
            }}
            onError={() => {
              console.error('[GoogleMap] script failed to load');
              setIsMapScriptLoaded(false);
              setMapLoadError('Google Maps failed to load. Please check your connection or try again.');
            }}
          />
        )}
      </div>
    </div>
  );
}
