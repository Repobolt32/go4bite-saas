'use client';

import { useEffect, useRef, useState } from 'react';
import { Bike, Check, Copy } from 'lucide-react';

export const RAPIDO_APP_URL = 'rapido://';
export const RAPIDO_PLAY_STORE_URL =
  'https://play.google.com/store/apps/details?id=com.rapido.passenger';
export const RAPIDO_APP_STORE_URL =
  'https://apps.apple.com/in/app/rapido-bike-taxi/id1476498553';
export const COPY_FEEDBACK_MS = 1500;
export const RAPIDO_FALLBACK_DELAY_MS = 1500;

const IOS_UA_RE = /iPhone|iPad|iPod/i;

export function getRapidoStoreUrl(userAgent: string): string {
  return IOS_UA_RE.test(userAgent) ? RAPIDO_APP_STORE_URL : RAPIDO_PLAY_STORE_URL;
}

async function writeClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to the legacy path (e.g. plain-HTTP / permissions denied).
    }
  }

  if (typeof document === 'undefined') return false;

  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '0';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    const copied =
      typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

type CopyRowKey = 'name' | 'phone' | 'address' | 'location';

interface CopyRow {
  key: CopyRowKey;
  label: string;
  value: string;
}

export interface RapidoDropActionsProps {
  receiverName: string;
  phone: string;
  address: string;
  location: string | null;
  navigate?: (url: string) => void;
}

export default function RapidoDropActions({
  receiverName,
  phone,
  address,
  location,
  navigate,
}: RapidoDropActionsProps) {
  const [copiedKey, setCopiedKey] = useState<CopyRowKey | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rapidoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      if (rapidoTimerRef.current) clearTimeout(rapidoTimerRef.current);
    },
    [],
  );

  const rows: CopyRow[] = [
    { key: 'name', label: 'Receiver name', value: receiverName },
    { key: 'phone', label: 'Phone', value: phone },
    { key: 'address', label: 'Address', value: address },
  ];
  if (location) {
    rows.push({ key: 'location', label: 'Location', value: location });
  }

  const handleCopy = async (key: CopyRowKey, value: string) => {
    const copied = await writeClipboard(value);
    if (!copied) return;
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    setCopiedKey(key);
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedKey(null);
    }, COPY_FEEDBACK_MS);
  };

  const handleOpenRapido = () => {
    const go =
      navigate ??
      ((url: string) => {
        if (typeof window !== 'undefined') window.location.href = url;
      });

    if (rapidoTimerRef.current) clearTimeout(rapidoTimerRef.current);
    go(RAPIDO_APP_URL);

    const storeUrl = getRapidoStoreUrl(
      typeof navigator !== 'undefined' ? navigator.userAgent : '',
    );
    rapidoTimerRef.current = setTimeout(() => {
      rapidoTimerRef.current = null;
      go(storeUrl);
    }, RAPIDO_FALLBACK_DELAY_MS);
  };

  return (
    <div className="space-y-3">
      {rows.map((row) => {
        const isCopied = copiedKey === row.key;
        return (
          <div
            key={row.key}
            data-testid={`rapido-drop-row-${row.key}`}
            className="flex items-start gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
          >
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                {row.label}
              </p>
              <p className="mt-1 select-all break-words text-base font-medium text-slate-900">
                {row.value}
              </p>
            </div>
            <button
              type="button"
              onClick={() => handleCopy(row.key, row.value)}
              aria-label={isCopied ? `Copied ${row.label.toLowerCase()}` : `Copy ${row.label.toLowerCase()}`}
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm font-semibold text-slate-800 active:bg-slate-200"
            >
              {isCopied ? (
                <Check size={16} aria-hidden="true" className="text-emerald-600" />
              ) : (
                <Copy size={16} aria-hidden="true" />
              )}
              <span>{isCopied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        );
      })}

      <button
        type="button"
        onClick={handleOpenRapido}
        className="mt-5 inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-2xl bg-orange-500 px-4 text-base font-bold text-white shadow-sm active:bg-orange-600"
      >
        <Bike size={20} aria-hidden="true" />
        <span>Open Rapido</span>
      </button>
    </div>
  );
}
