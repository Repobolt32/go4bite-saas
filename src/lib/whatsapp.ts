import { formatINR } from './money';

export interface WhatsAppTemplateButtonComponent {
  type: 'button';
  sub_type: 'url' | 'quick_reply' | 'copy_code';
  index: string;
  parameters: Array<{ type: 'text'; text: string }>;
}

export interface SendWhatsAppTemplateOptions {
  to: string;
  parameters: [string, string, string, string, string] | string[];
  templateName?: string;
  templateLang?: string;
  phoneNumberId?: string;
  accessToken?: string;
  apiBaseUrl?: string;
  graphVersion?: string;
  buttonComponents?: WhatsAppTemplateButtonComponent[];
}

export type SendWhatsAppResult =
  | { status: 'sent'; messageId: string }
  | { status: 'retryable'; error: string; statusCode?: number }
  | { status: 'terminal'; error: string; statusCode?: number; authError?: boolean };

/**
 * Normalizes phone numbers to standard E.164.
 * Strips whitespace, hyphens, parentheses, and dots.
 * Validates E.164 (+ followed by 7-15 digits, first non-zero).
 */
export function normalizePhoneNumber(
  rawPhone: string | null | undefined,
  defaultCountryCode?: string
): string | null {
  if (!rawPhone || typeof rawPhone !== 'string') return null;
  const cleaned = rawPhone.replace(/[\s\-().]/g, '');
  if (!cleaned) return null;

  if (cleaned.startsWith('+')) {
    return /^\+[1-9]\d{6,14}$/.test(cleaned) ? cleaned : null;
  }

  const withoutLeadingZeros = cleaned.replace(/^0+/, '');
  if (!withoutLeadingZeros || !/^\d+$/.test(withoutLeadingZeros)) return null;

  let cc = defaultCountryCode || process.env.NEXT_PUBLIC_RESTO_COUNTRY_CODE || '+91';
  cc = cc.trim();
  if (!cc.startsWith('+')) cc = `+${cc}`;

  const candidate = `${cc}${withoutLeadingZeros}`;
  return /^\+[1-9]\d{6,14}$/.test(candidate) ? candidate : null;
}

/**
 * Builds the 5 positional body parameters for the approved WhatsApp template:
 * 1. Customer first name (fallback: 'there')
 * 2. Order reference (friendly_id, else last 6 alphanumeric characters of UUID uppercase)
 * 3. Item summary ('name x qty', comma-joined, capped at 200 chars, fallback: 'your order')
 * 4. Total INR (formatted via shared formatINR)
 * 5. Tracking URL
 *
 * Guaranteed: Contains no delivery code, address, full phone number, or payment details.
 */
export function buildWhatsAppOrderParameters(
  order: {
    id: string;
    friendly_id?: string | null;
    customer_name?: string | null;
    items?: unknown;
    total_amount: number | string;
  },
  trackingUrl: string
): [string, string, string, string, string] {
  // Param 1: First name
  const rawName = (order.customer_name || '').trim();
  const firstName = rawName.split(/\s+/)[0] || 'there';

  // Param 2: Order reference
  const orderRef =
    order.friendly_id && order.friendly_id.trim()
      ? order.friendly_id.trim()
      : order.id
        ? order.id.replace(/[^a-zA-Z0-9]/g, '').slice(-6).toUpperCase()
        : 'ORDER';

  // Param 3: Item summary
  let summary = 'your order';
  let parsedItems: Array<{ name?: string; item_name?: string; quantity?: number }> = [];
  if (Array.isArray(order.items)) {
    parsedItems = order.items;
  } else if (typeof order.items === 'string') {
    try {
      const parsed = JSON.parse(order.items);
      if (Array.isArray(parsed)) parsedItems = parsed;
    } catch {
      // fallback to 'your order'
    }
  }

  if (parsedItems.length > 0) {
    const formatted = parsedItems
      .map((it) => {
        const name = (it.name || it.item_name || 'Item').trim();
        const qty = Number(it.quantity) || 1;
        return `${name} x ${qty}`;
      })
      .filter(Boolean)
      .join(', ');
    if (formatted) {
      summary = formatted.length > 200 ? `${formatted.slice(0, 197)}...` : formatted;
    }
  }

  // Param 4: Total INR
  const total = formatINR(Number(order.total_amount));

  // Param 5: Tracking URL
  return [firstName, orderRef, summary, total, trackingUrl];
}

/**
 * Dispatches a template message via Meta WhatsApp Cloud API.
 * Adheres strictly to the 8-second timeout, privacy constraints, and retry classification.
 */
export async function sendWhatsAppTemplate(
  options: SendWhatsAppTemplateOptions
): Promise<SendWhatsAppResult> {
  const phoneNumberId = options.phoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID;
  const accessToken = options.accessToken || process.env.WHATSAPP_ACCESS_TOKEN;
  const templateName = options.templateName || process.env.WHATSAPP_TEMPLATE_NAME;
  const templateLang = options.templateLang || process.env.WHATSAPP_TEMPLATE_LANG || 'en';
  const apiBaseUrl = (
    options.apiBaseUrl ||
    process.env.WHATSAPP_API_BASE_URL ||
    'https://graph.facebook.com'
  ).replace(/\/+$/, '');
  const graphVersion = (
    options.graphVersion ||
    process.env.WHATSAPP_GRAPH_VERSION ||
    'v23.0'
  ).replace(/^\/+/, '');

  if (!phoneNumberId || !accessToken || !templateName) {
    return {
      status: 'terminal',
      error: 'Missing required WhatsApp configuration (phone number ID, token, or template name)',
    };
  }

  const url = `${apiBaseUrl}/${graphVersion}/${phoneNumberId}/messages`;

  const body = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: options.to,
    type: 'template',
    template: {
      name: templateName,
      language: {
        code: templateLang,
      },
      components: [
        {
          type: 'body',
          parameters: options.parameters.map((param) => ({
            type: 'text',
            text: param,
          })),
        },
        ...(options.buttonComponents ?? []),
      ],
    },
  };

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });

    if (res.ok) {
      const data = (await res.json()) as { messages?: Array<{ id: string }> };
      const messageId = data?.messages?.[0]?.id;
      if (messageId) {
        return { status: 'sent', messageId };
      }
      return {
        status: 'retryable',
        error: 'Missing message id in WhatsApp response',
        statusCode: res.status,
      };
    }

    const statusCode = res.status;
    let errorDetail = `HTTP ${statusCode}`;
    try {
      const errJson = await res.json();
      if (errJson?.error?.message) {
        errorDetail = `HTTP ${statusCode}: ${errJson.error.message}`;
      }
    } catch {
      // non-JSON response body
    }

    if (statusCode === 429 || statusCode >= 500) {
      return { status: 'retryable', error: errorDetail, statusCode };
    }

    if (statusCode === 401 || statusCode === 403) {
      return { status: 'terminal', error: errorDetail, statusCode, authError: true };
    }

    // Other 4xx client errors (400, 404, etc.) are terminal
    return { status: 'terminal', error: errorDetail, statusCode };
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      status: 'retryable',
      error: isTimeout
        ? 'Request timed out (8s limit)'
        : err instanceof Error
          ? err.message
          : 'Network error',
    };
  }
}

/**
 * Dispatches a WhatsApp Authentication OTP template message via Meta Cloud API.
 * Fails closed if WHATSAPP_OTP_TEMPLATE_NAME is unset/empty without falling back
 * to WHATSAPP_TEMPLATE_NAME. Makes a single request with no automatic retries and
 * never logs phoneE164 or code.
 */
export async function sendWhatsAppOtp(
  phoneE164: string,
  code: string
): Promise<SendWhatsAppResult> {
  const templateName = process.env.WHATSAPP_OTP_TEMPLATE_NAME?.trim();
  if (!templateName) {
    return {
      status: 'terminal',
      error:
        'Missing required WhatsApp OTP template configuration (WHATSAPP_OTP_TEMPLATE_NAME)',
    };
  }

  const templateLang = process.env.WHATSAPP_OTP_TEMPLATE_LANG?.trim() || 'en';

  return sendWhatsAppTemplate({
    to: phoneE164,
    templateName,
    templateLang,
    parameters: [code],
    buttonComponents: [
      {
        type: 'button',
        sub_type: 'url',
        index: '0',
        parameters: [{ type: 'text', text: code }],
      },
    ],
  });
}
