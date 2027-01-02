import QRCode from 'qrcode';
import { normalizeTenantSlug } from '@/lib/tenantSlug';
import { normalizePhoneNumber } from '@/lib/whatsapp';

const DEFAULT_COUNTRY_CODE = '91';
const DIGITS_ONLY_RE = /^\d+$/;

export const QR_QUIET_ZONE = 2;

export interface VisitingCardInput {
  name: string;
  phone: string;
  visitingCardAddress?: string | null;
  address?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
}

export interface VisitingCardData {
  name: string;
  formattedPhone: string;
  waDigits: string;
  displayAddress: string;
  websiteUrl: string;
  waMeUrl: string;
}

export interface VisitingCardOptions {
  fallbackOrigin?: string;
  /**
   * Tenant storefront slug. When valid, the website URL encoded in the WhatsApp
   * message is `${base}/${slug}`; when missing or invalid no website is encoded
   * (never the bare apex origin).
   */
  tenantSlug?: string | null;
}

export interface QrMatrix {
  size: number;
  data: Uint8Array;
}

function getCountryCode(): string {
  const raw = (process.env.NEXT_PUBLIC_RESTO_COUNTRY_CODE ?? '').trim().replace(/^\+/, '');
  return raw && DIGITS_ONLY_RE.test(raw) ? raw : DEFAULT_COUNTRY_CODE;
}

function stripTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function formatFallbackAddress(input: VisitingCardInput): string {
  const street = (input.address ?? '').trim();
  const city = (input.city ?? '').trim();
  const state = (input.state ?? '').trim();
  const pincode = (input.pincode ?? '').trim();
  const stateAndPin = [state, pincode].filter(Boolean).join(' - ');
  return [street, city, stateAndPin].filter(Boolean).join(', ');
}

function normalizeForWhatsApp(rawPhone: string, countryCode: string): string | null {
  const trimmed = rawPhone.trim();
  if (!trimmed) return null;

  const digitsOnly = trimmed.replace(/[\s\-().]/g, '');
  if (
    DIGITS_ONLY_RE.test(digitsOnly) &&
    digitsOnly.length === 10 + countryCode.length &&
    digitsOnly.startsWith(countryCode)
  ) {
    return normalizePhoneNumber(digitsOnly.slice(countryCode.length), countryCode);
  }
  return normalizePhoneNumber(trimmed, countryCode);
}

function formatDisplayPhone(e164: string | null, rawPhone: string, countryCode: string): string {
  if (!e164) return rawPhone.trim();
  const prefix = `+${countryCode}`;
  if (e164.startsWith(prefix)) {
    const local = e164.slice(prefix.length);
    if (/^\d{10}$/.test(local)) {
      return `${prefix} ${local.slice(0, 5)} ${local.slice(5)}`;
    }
  }
  return e164;
}

/**
 * Derive normalized display fields and the `https://wa.me/...` QR payload from
 * the restaurant profile (or live form state).
 *
 * The WhatsApp message links to the tenant storefront (`${base}/${tenantSlug}`)
 * so scanning the card from any tenant's admin never points customers at the
 * bare apex deployment or another tenant's menu.
 */
export function buildVisitingCardData(
  input: VisitingCardInput,
  options?: VisitingCardOptions,
): VisitingCardData {
  const name = input.name.trim();
  const countryCode = getCountryCode();
  const e164 = normalizeForWhatsApp(input.phone ?? '', countryCode);
  const waDigits = e164 ? e164.slice(1) : '';
  const formattedPhone = formatDisplayPhone(e164, input.phone ?? '', countryCode);

  const customAddress = (input.visitingCardAddress ?? '').trim();
  const displayAddress = customAddress || formatFallbackAddress(input);

  const baseUrl = stripTrailingSlash(
    process.env.NEXT_PUBLIC_RESTO_APP_URL || options?.fallbackOrigin || '',
  );
  const tenantSlug = normalizeTenantSlug(options?.tenantSlug);
  const websiteUrl = baseUrl && tenantSlug ? `${baseUrl}/${tenantSlug}` : '';

  let waMeUrl = '';
  if (waDigits) {
    const recipient = name || 'there';
    const message = websiteUrl
      ? `Hi ${recipient}, I'd like to order from our website: ${websiteUrl}`
      : `Hi ${recipient}, I'd like to order.`;
    waMeUrl = `https://wa.me/${waDigits}?text=${encodeURIComponent(message)}`;
  }

  return {
    name,
    formattedPhone,
    waDigits,
    displayAddress,
    websiteUrl,
    waMeUrl,
  };
}

export function createQrMatrix(payload: string): QrMatrix | null {
  if (!payload) return null;
  const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  return { size: qr.modules.size, data: Uint8Array.from(qr.modules.data) };
}

export function buildQrSvgPath(matrix: QrMatrix, quietZone: number = QR_QUIET_ZONE): string {
  const { size, data } = matrix;
  const parts: string[] = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (data[y * size + x]) {
        parts.push(`M${x + quietZone},${y + quietZone}h1v1h-1z`);
      }
    }
  }
  return parts.join('');
}

function dataUrlToBlob(dataUrl: string, mimeType: string): Blob {
  const commaIdx = dataUrl.indexOf(',');
  const base64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

const QR_EXPORT_OPTIONS = {
  width: 1024,
  margin: QR_QUIET_ZONE,
  errorCorrectionLevel: 'M' as const,
  color: {
    dark: '#1a060b',
    light: '#ffffff',
  },
};

export async function generateQrPngBlob(payload: string): Promise<Blob> {
  if (!payload) {
    throw new Error('Cannot generate QR code without a valid WhatsApp payload.');
  }
  const dataUrl = await QRCode.toDataURL(payload, QR_EXPORT_OPTIONS);
  return dataUrlToBlob(dataUrl, 'image/png');
}

export async function generateQrSvg(payload: string): Promise<string> {
  if (!payload) {
    throw new Error('Cannot generate QR code without a valid WhatsApp payload.');
  }
  return QRCode.toString(payload, {
    type: 'svg',
    ...QR_EXPORT_OPTIONS,
  });
}
