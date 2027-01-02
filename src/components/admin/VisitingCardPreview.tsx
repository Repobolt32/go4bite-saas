'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, MapPin, Phone, QrCode } from 'lucide-react';
import { useToast } from '@/components/ui/ToastProvider';
import {
  buildQrSvgPath,
  buildVisitingCardData,
  createQrMatrix,
  generateQrPngBlob,
  generateQrSvg,
  QR_QUIET_ZONE,
  type VisitingCardInput,
} from '@/lib/visitingCard';
import { buildVisitingCardSvg, svgToPngBlob } from '@/lib/visitingCardImage';

export const CARD_WIDTH = 1050;
export const CARD_HEIGHT = 600;

export interface VisitingCardSocialLink {
  label: string;
  url: string;
}

export interface VisitingCardPreviewProps {
  profile: VisitingCardInput;
  tenantSlug?: string | null;
  socialLinks?: VisitingCardSocialLink[];
}

function GoldOrnament() {
  return (
    <svg width="112" height="16" viewBox="0 0 112 16" fill="none" aria-hidden="true">
      <path d="M4 8H42" stroke="#D4AF37" strokeWidth="1.2" />
      <path d="M70 8H108" stroke="#D4AF37" strokeWidth="1.2" />
      <path d="M56 2L62 8L56 14L50 8L56 2Z" stroke="#D4AF37" strokeWidth="1.4" fill="#4A0E17" />
      <circle cx="45" cy="8" r="2" fill="#D4AF37" />
      <circle cx="67" cy="8" r="2" fill="#D4AF37" />
    </svg>
  );
}

function slugifyName(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'restaurant'
  );
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function VisitingCardPreview({
  profile,
  tenantSlug,
  socialLinks,
}: VisitingCardPreviewProps) {
  const { push } = useToast();
  const containerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.62);
  const [clientOrigin, setClientOrigin] = useState('');
  const [downloading, setDownloading] = useState<'card' | 'qr-png' | 'qr-svg' | null>(null);

  useEffect(() => {
    setClientOrigin(window.location.origin);
  }, []);

  const card = useMemo(
    () => buildVisitingCardData(profile, { fallbackOrigin: clientOrigin, tenantSlug }),
    [profile, clientOrigin, tenantSlug],
  );

  const qrMatrix = useMemo(
    () => (card.waMeUrl ? createQrMatrix(card.waMeUrl) : null),
    [card.waMeUrl],
  );

  const qrPath = useMemo(() => (qrMatrix ? buildQrSvgPath(qrMatrix) : ''), [qrMatrix]);

  const configuredSocials = useMemo(
    () => (socialLinks ?? []).filter((link) => link.url.trim().length > 0),
    [socialLinks],
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const updateScale = () => {
      const width = el.clientWidth;
      if (width > 0) {
        setScale(Math.min(1, width / CARD_WIDTH));
      }
    };

    updateScale();
    const observer = new ResizeObserver(updateScale);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const qrViewBoxSize = qrMatrix ? qrMatrix.size + QR_QUIET_ZONE * 2 : 0;
  const fileSlug = slugifyName(card.name);

  const runDownload = async (
    kind: 'card' | 'qr-png' | 'qr-svg',
    filename: string,
    buildBlob: () => Promise<Blob>,
    fallbackMessage: string,
  ) => {
    setDownloading(kind);
    try {
      const blob = await buildBlob();
      if (blob.size === 0) {
        throw new Error('Export returned an empty file.');
      }
      triggerBlobDownload(blob, filename);
    } catch (err) {
      push(err instanceof Error ? err.message : fallbackMessage, 'error');
    } finally {
      setDownloading(null);
    }
  };

  const handleDownloadCard = () => {
    void runDownload(
      'card',
      `${fileSlug}-visiting-card.png`,
      async () => {
        const svg = buildVisitingCardSvg(card, qrMatrix, {
          socialLabels: configuredSocials.map((link) => link.label),
        });
        const blob = await svgToPngBlob(svg, CARD_WIDTH, CARD_HEIGHT, 2);
        if (!blob || blob.size === 0) {
          throw new Error('Card image export returned an empty file.');
        }
        return blob;
      },
      'Failed to download visiting card.',
    );
  };

  const handleDownloadQrPng = () => {
    if (!card.waMeUrl) return;
    void runDownload(
      'qr-png',
      `${fileSlug}-whatsapp-qr.png`,
      () => generateQrPngBlob(card.waMeUrl),
      'Failed to download QR PNG.',
    );
  };

  const handleDownloadQrSvg = () => {
    if (!card.waMeUrl) return;
    void runDownload(
      'qr-svg',
      `${fileSlug}-whatsapp-qr.svg`,
      async () =>
        new Blob([await generateQrSvg(card.waMeUrl)], { type: 'image/svg+xml' }),
      'Failed to download QR SVG.',
    );
  };

  return (
    <section
      aria-label="Visiting card preview"
      className="md:col-span-2 pt-4 border-t border-slate-100 space-y-3"
    >
      <div className="flex items-baseline justify-between">
        <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">
          Visiting card preview
        </h3>
        <span className="text-xs text-slate-400">Updates live as you type</span>
      </div>

      <div
        ref={containerRef}
        className="w-full overflow-hidden rounded-xl border border-slate-200 bg-slate-50"
        style={{ height: Math.round(CARD_HEIGHT * scale) }}
      >
        <div
          style={{
            width: CARD_WIDTH,
            height: CARD_HEIGHT,
            transform: `scale(${scale})`,
            transformOrigin: 'top left',
            background:
              'radial-gradient(circle at 30% 25%, #5C1420 0%, #4A0E17 65%, #370810 100%)',
            color: '#FBF5E6',
            fontFamily: 'var(--font-jakarta), system-ui, sans-serif',
          }}
          className="relative flex flex-col justify-between p-7 select-none"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-4 border border-[#D4AF37]/80"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-6 border border-[#D4AF37]/45"
          />

          <div className="relative z-10 flex justify-center pt-1">
            <GoldOrnament />
          </div>

          <div className="relative z-10 flex flex-1 items-center justify-between gap-12 px-10">
            <div className="min-w-0 flex-1 space-y-5">
              <h4
                style={{ fontFamily: "Georgia, 'Times New Roman', serif" }}
                className="text-5xl font-bold leading-tight tracking-wide text-[#FBF5E6] break-words"
              >
                {card.name || 'Your Business Name'}
              </h4>

              <div className="h-px w-full bg-[#D4AF37]/60" />

              <div className="flex items-center gap-4 text-2xl font-medium tracking-wide text-[#FBF5E6]">
                <Phone className="h-6 w-6 shrink-0 text-[#D4AF37]" aria-hidden="true" />
                <span>{card.formattedPhone || '+91 XXXXX XXXXX'}</span>
              </div>

              <div className="h-px w-full bg-[#D4AF37]/60" />

              <div className="flex items-start gap-4 text-xl leading-relaxed text-[#F5EAD2]">
                <MapPin className="mt-1 h-6 w-6 shrink-0 text-[#D4AF37]" aria-hidden="true" />
                <p className="whitespace-pre-line break-words">
                  {card.displayAddress || 'Enter your business address'}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 flex-col items-center gap-4">
              <div className="rounded-xl border-2 border-[#D4AF37] bg-white p-3.5 shadow-lg">
                {qrMatrix ? (
                  <svg
                    role="img"
                    aria-label="WhatsApp order QR"
                    width="240"
                    height="240"
                    viewBox={`0 0 ${qrViewBoxSize} ${qrViewBoxSize}`}
                    shapeRendering="crispEdges"
                  >
                    <rect width={qrViewBoxSize} height={qrViewBoxSize} fill="#ffffff" />
                    <path d={qrPath} fill="#1a060b" />
                  </svg>
                ) : (
                  <div
                    role="img"
                    aria-label="WhatsApp order QR unavailable"
                    className="flex h-[240px] w-[240px] items-center justify-center text-center text-sm font-medium text-slate-500"
                  >
                    Enter a valid 10-digit phone number to preview QR
                  </div>
                )}
              </div>

              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#E6C875]">
                Scan to order on WhatsApp
              </p>

              {configuredSocials.length > 0 && (
                <div className="flex items-center gap-3 text-xs text-[#FBF5E6]">
                  <span className="uppercase tracking-wider text-[#D4AF37]">Follow Us</span>
                  {configuredSocials.map((link) => (
                    <span key={link.label}>{link.label}</span>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="relative z-10 flex justify-center pb-1">
            <GoldOrnament />
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={handleDownloadCard}
          disabled={downloading !== null}
          className="inline-flex items-center gap-2 rounded-xl bg-[#4A0E17] px-4 py-2.5 text-sm font-bold text-[#FBF5E6] shadow-sm hover:bg-[#5C1420] disabled:opacity-50"
        >
          <Download size={16} aria-hidden="true" />
          {downloading === 'card' ? 'Exporting card…' : 'Download card'}
        </button>

        <button
          type="button"
          onClick={handleDownloadQrPng}
          disabled={downloading !== null || !card.waMeUrl}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
        >
          <QrCode size={16} aria-hidden="true" />
          {downloading === 'qr-png' ? 'Exporting QR…' : 'Download QR'}
        </button>

        <button
          type="button"
          onClick={handleDownloadQrSvg}
          disabled={downloading !== null || !card.waMeUrl}
          className="inline-flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
        >
          <QrCode size={16} aria-hidden="true" />
          {downloading === 'qr-svg' ? 'Exporting SVG…' : 'Download QR (SVG)'}
        </button>
      </div>
    </section>
  );
}
