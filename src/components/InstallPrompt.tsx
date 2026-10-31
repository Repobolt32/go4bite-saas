"use client";

import { useEffect, useState } from 'react';
import { Download, X } from 'lucide-react';
import { restaurant } from '../../config/restaurant';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

type CapacitorWindow = Window & {
  Capacitor?: { isNativePlatform?: () => boolean };
};

const SNOOZE_KEY = 'resto_install_snooze_v1';
const SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;

function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) {
    return true;
  }
  return (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function isIosSafari(): boolean {
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return ios && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua);
}

function isSnoozed(): boolean {
  try {
    const raw = localStorage.getItem(SNOOZE_KEY);
    if (!raw) return false;
    const at = Number(raw);
    return Number.isFinite(at) && Date.now() - at < SNOOZE_MS;
  } catch {
    return false;
  }
}

function snooze(): void {
  try {
    localStorage.setItem(SNOOZE_KEY, String(Date.now()));
  } catch {
    // storage unavailable (private mode) — banner simply reappears next visit
  }
}

export default function InstallPrompt() {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [mode, setMode] = useState<'prompt' | 'ios' | null>(null);

  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    if (!('serviceWorker' in navigator)) return;
    const capacitor = (window as CapacitorWindow).Capacitor;
    if (capacitor?.isNativePlatform?.()) return;
    navigator.serviceWorker.register('/sw.js').catch(() => {
      // registration is best-effort; push registration retries on rider pages
    });
  }, []);

  useEffect(() => {
    if (isStandalone() || isSnoozed()) return;

    if (isIosSafari()) {
      setMode('ios');
      return;
    }

    const onPrompt = (event: Event) => {
      event.preventDefault();
      setDeferred(event as BeforeInstallPromptEvent);
      setMode('prompt');
    };
    const onInstalled = () => {
      snooze();
      setDeferred(null);
      setMode(null);
    };

    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const handleInstall = async () => {
    if (!deferred) return;
    const event = deferred;
    setDeferred(null);
    setMode(null);
    try {
      await event.prompt();
    } catch {
      // prompt no longer available — user can still install from the browser menu
    }
  };

  const handleDismiss = () => {
    snooze();
    setMode(null);
  };

  if (!mode) return null;

  return (
    <div
      data-testid="install-prompt"
      className="mx-4 mt-4 flex items-center gap-3 rounded-2xl border border-store-ink/5 bg-store-card p-3 shadow-sm"
    >
      <div className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-store-accent/10 text-store-accent">
        <Download size={18} aria-hidden />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-bold text-store-ink">Get the {restaurant.name} app</p>
        <p className="text-xs text-store-muted">
          {mode === 'ios'
            ? 'Tap Share, then "Add to Home Screen".'
            : 'Faster reordering and order updates.'}
        </p>
      </div>
      {mode === 'prompt' && (
        <button
          type="button"
          onClick={handleInstall}
          className="shrink-0 rounded-xl bg-store-accent px-3 py-2 text-xs font-bold text-white transition-transform active:scale-95"
        >
          Install
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss install prompt"
        onClick={handleDismiss}
        className="shrink-0 rounded-full p-1.5 text-store-muted hover:text-store-ink"
      >
        <X size={16} aria-hidden />
      </button>
    </div>
  );
}
