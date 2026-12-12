const DEFAULT_COUNTRY_CODE = '91';
const TEN_DIGITS_RE = /^\d{10}$/;
const DIGITS_ONLY_RE = /^\d+$/;

/** Return the configured recovery country calling code without a leading `+` (defaults to `'91'`). */
export function getRecoveryCountryCode(): string {
  const raw = (process.env.RECOVERY_PHONE_COUNTRY_CODE ?? '').trim().replace(/^\+/, '');
  if (!raw || !DIGITS_ONLY_RE.test(raw)) {
    return DEFAULT_COUNTRY_CODE;
  }
  return raw;
}

/** Normalize a customer phone input to a canonical 10-digit local string, or `null` if invalid. */
export function normalizePhone(input: unknown): string | null {
  if (typeof input !== 'string') return null;

  const cleaned = input.replace(/[\s\-().]/g, '');
  if (!cleaned) return null;

  const cc = getRecoveryCountryCode();

  if (cleaned.startsWith('+')) {
    const rest = cleaned.slice(1);
    if (rest.startsWith(cc) && rest.length === cc.length + 10) {
      const local = rest.slice(cc.length);
      return TEN_DIGITS_RE.test(local) ? local : null;
    }
    return null;
  }

  if (!DIGITS_ONLY_RE.test(cleaned)) return null;

  if (cleaned.length === 10) {
    return cleaned;
  }

  if (cleaned.length === 11 && cleaned.startsWith('0')) {
    return cleaned.slice(1);
  }

  if (cleaned.length === 10 + cc.length && cleaned.startsWith(cc)) {
    return cleaned.slice(cc.length);
  }

  return null;
}

/** Format a canonical 10-digit local phone number into E.164 for WhatsApp recovery delivery. */
export function toRecoveryE164(phoneLocal: string): string {
  return `+${getRecoveryCountryCode()}${phoneLocal}`;
}
