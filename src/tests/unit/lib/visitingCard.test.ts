import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  buildVisitingCardData,
  createQrMatrix,
  generateQrPngBlob,
  generateQrSvg,
  buildQrSvgPath,
  QR_QUIET_ZONE,
} from '@/lib/visitingCard';
import { buildVisitingCardSvg } from '@/lib/visitingCardImage';

const BASE_INPUT = {
  name: 'Spice Garden',
  phone: '9123456780',
  address: '12 Temple Street',
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560001',
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('buildVisitingCardData', () => {
  it('formats a valid Indian phone number and builds a wa.me URL', () => {
    const card = buildVisitingCardData(BASE_INPUT, { tenantSlug: 'spice-garden' });

    expect(card.name).toBe('Spice Garden');
    expect(card.formattedPhone).toBe('+91 91234 56780');
    expect(card.waDigits).toBe('919123456780');
    expect(card.waMeUrl).toMatch(/^https:\/\/wa\.me\/919123456780\?text=/);
  });

  it('already country-prefixed numbers are not double-prefixed', () => {
    const card = buildVisitingCardData({ ...BASE_INPUT, phone: '91 91234 56780' });

    expect(card.formattedPhone).toBe('+91 91234 56780');
    expect(card.waDigits).toBe('919123456780');
  });

  it('uses NEXT_PUBLIC_RESTO_COUNTRY_CODE for normalization and display', () => {
    vi.stubEnv('NEXT_PUBLIC_RESTO_COUNTRY_CODE', '+44');

    const card = buildVisitingCardData({ ...BASE_INPUT, phone: '07911 123456' });

    expect(card.waDigits).toBe('447911123456');
    expect(card.formattedPhone).toBe('+44 79111 23456');
  });

  it('keeps the raw phone and omits the QR payload for an invalid number', () => {
    const card = buildVisitingCardData({ ...BASE_INPUT, phone: 'not-a-phone' });

    expect(card.formattedPhone).toBe('not-a-phone');
    expect(card.waDigits).toBe('');
    expect(card.waMeUrl).toBe('');
  });

  it('prefers visiting_card_address and trims only outer whitespace, preserving internal newlines', () => {
    const card = buildVisitingCardData({
      ...BASE_INPUT,
      visitingCardAddress: '  Ground Floor\nNear Clock Tower\nBengaluru 560001  ',
    });

    expect(card.displayAddress).toBe('Ground Floor\nNear Clock Tower\nBengaluru 560001');
  });

  it('falls back to address, city, state and pincode when visiting_card_address is blank', () => {
    const card = buildVisitingCardData({ ...BASE_INPUT, visitingCardAddress: '   ' });

    expect(card.displayAddress).toBe('12 Temple Street, Bengaluru, Karnataka - 560001');
  });

  it('encodes the tenant storefront URL (never the apex home) in the WhatsApp message', () => {
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://orders.example.com/');

    const card = buildVisitingCardData(BASE_INPUT, {
      tenantSlug: 'spice-garden',
      fallbackOrigin: 'https://wrong.example.com',
    });

    expect(card.websiteUrl).toBe('https://orders.example.com/spice-garden');
    const message = new URL(card.waMeUrl).searchParams.get('text');
    expect(message).toBe(
      "Hi Spice Garden, I'd like to order from our website: https://orders.example.com/spice-garden",
    );
  });

  it('normalizes and validates the tenant slug before appending it', () => {
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://orders.example.com');

    expect(
      buildVisitingCardData(BASE_INPUT, { tenantSlug: '  Spice-Garden ' }).websiteUrl,
    ).toBe('https://orders.example.com/spice-garden');

    for (const badSlug of ['admin', '../other', 'spice garden', '', undefined]) {
      const card = buildVisitingCardData(BASE_INPUT, { tenantSlug: badSlug });
      expect(card.websiteUrl).toBe('');
      expect(card.waMeUrl).not.toContain('orders.example.com');
    }
  });

  it('never falls back to the bare apex origin when tenantSlug is missing', () => {
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', '');
    const withOrigin = buildVisitingCardData(BASE_INPUT, {
      fallbackOrigin: 'https://orders.example.com/',
    });
    expect(withOrigin.websiteUrl).toBe('');

    const withSlug = buildVisitingCardData(BASE_INPUT, {
      fallbackOrigin: 'https://orders.example.com/',
      tenantSlug: 'spice-garden',
    });
    expect(withSlug.websiteUrl).toBe('https://orders.example.com/spice-garden');

    const message = new URL(withOrigin.waMeUrl).searchParams.get('text');
    expect(message).toBe("Hi Spice Garden, I'd like to order.");
  });

  it('uses a neutral recipient when the business name is blank', () => {
    const card = buildVisitingCardData({ ...BASE_INPUT, name: '   ' }, { tenantSlug: 'spice-garden' });

    const message = new URL(card.waMeUrl).searchParams.get('text');
    expect(message).toMatch(/^Hi there, I'd like to order\.$/);
  });

  it('produces a different WhatsApp payload per tenant slug', () => {
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://orders.example.com');
    const a = buildVisitingCardData(BASE_INPUT, { tenantSlug: 'tenant-a' });
    const b = buildVisitingCardData(BASE_INPUT, { tenantSlug: 'tenant-b' });

    expect(a.waMeUrl).not.toBe(b.waMeUrl);
    expect(new URL(a.waMeUrl).searchParams.get('text')).toContain('/tenant-a');
    expect(new URL(b.waMeUrl).searchParams.get('text')).toContain('/tenant-b');
  });
});

describe('QR generation', () => {
  it('creates a QR matrix for a payload and returns null for an empty payload', () => {
    expect(createQrMatrix('')).toBeNull();
    expect(createQrMatrix(null as unknown as string)).toBeNull();

    const matrix = createQrMatrix('hello');
    expect(matrix).not.toBeNull();
    expect(matrix!.size).toBe(21); // QR version 1 for a short payload
    expect(matrix!.data).toHaveLength(matrix!.size * matrix!.size);
    // Known QR spec finder pattern in the top-left corner.
    const row0 = Array.from(matrix!.data.slice(0, 7));
    expect(row0).toEqual([1, 1, 1, 1, 1, 1, 1]);
    const row1 = Array.from(matrix!.data.slice(matrix!.size, matrix!.size + 7));
    expect(row1).toEqual([1, 0, 0, 0, 0, 0, 1]);
  });

  it('is deterministic for the same payload and differs for different tenant links', () => {
    const a1 = createQrMatrix('https://wa.me/919123456780?text=tenant-a');
    const a2 = createQrMatrix('https://wa.me/919123456780?text=tenant-a');
    const b = createQrMatrix('https://wa.me/919123456780?text=tenant-b');

    expect(Array.from(a1!.data)).toEqual(Array.from(a2!.data));
    expect(Array.from(a1!.data)).not.toEqual(Array.from(b!.data));
  });

  it('builds an SVG path shifted by the quiet zone with one subpath per dark module', () => {
    const matrix = createQrMatrix('hello')!;
    const path = buildQrSvgPath(matrix);

    const darkCount = Array.from(matrix.data).filter((cell) => cell === 1).length;
    expect(path.match(/h1v1h-1z/g)).toHaveLength(darkCount);
    // Quiet zone default is 2 modules, so the top-left finder starts at (2, 2).
    expect(path.startsWith('M2,2h1v1h-1z')).toBe(true);

    const custom = buildQrSvgPath(matrix, 0);
    expect(QR_QUIET_ZONE).toBe(2);
    expect(custom.startsWith('M0,0h1v1h-1z')).toBe(true);
  });

  it('generates a PNG blob with a valid signature and 1024x1024 IHDR dimensions', async () => {
    const blob = await generateQrPngBlob('https://wa.me/919123456780?text=test');

    expect(blob.type).toBe('image/png');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    expect(Array.from(bytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(bytes.buffer);
    expect(view.getUint32(16)).toBe(1024);
    expect(view.getUint32(20)).toBe(1024);
  });

  it('rejects PNG and SVG generation for an empty payload', async () => {
    await expect(generateQrPngBlob('')).rejects.toThrow(/valid WhatsApp payload/i);
    await expect(generateQrSvg('')).rejects.toThrow(/valid WhatsApp payload/i);
  });

  it('generates an SVG document containing the QR path', async () => {
    const svg = await generateQrSvg('https://wa.me/919123456780?text=test');

    expect(svg).toContain('<svg');
    expect(svg).toContain('width="1024"');
    expect(svg).toContain('height="1024"');
    expect(svg).toContain('<path');
  });
});

describe('buildVisitingCardSvg', () => {
  function sampleCard() {
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://orders.example.com');
    return buildVisitingCardData(
      {
        ...BASE_INPUT,
        name: 'Spice & <Co>',
        visitingCardAddress: 'Ground Floor\nNear Clock Tower',
      },
      { tenantSlug: 'spice-garden' },
    );
  }

  it('renders a 1050x600 SVG with business name, phone, address lines and QR modules', () => {
    const card = sampleCard();
    const matrix = createQrMatrix(card.waMeUrl)!;
    const svg = buildVisitingCardSvg(card, matrix);

    expect(svg).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(svg).toContain('width="1050"');
    expect(svg).toContain('height="600"');
    expect(svg).toContain('viewBox="0 0 1050 600"');
    expect(svg).toContain('Spice &amp; &lt;Co&gt;');
    expect(svg).toContain('+91 91234 56780');
    expect(svg).toContain('Ground Floor');
    expect(svg).toContain('Near Clock Tower');
    expect(svg).not.toContain('<script');
    expect(svg).toContain(buildQrSvgPath(matrix).slice(0, 60));
  });

  it('renders the phone/QR placeholder when no valid WhatsApp QR exists', () => {
    const card = buildVisitingCardData({ ...BASE_INPUT, phone: 'bad' }, { tenantSlug: 'spice-garden' });
    const svg = buildVisitingCardSvg(card, null);

    expect(svg).toContain('Enter a valid 10-digit phone number to preview QR');
    expect(svg).toContain('bad');
  });

  it('escapes XML-sensitive characters in all text fields', () => {
    const card = buildVisitingCardData(
      {
        ...BASE_INPUT,
        name: 'A & B "Cafe"',
        visitingCardAddress: '<b>Lane</b> & "Gate"',
      },
      { tenantSlug: 'ab' },
    );
    const svg = buildVisitingCardSvg(card, null);

    expect(svg).toContain('A &amp; B &quot;Cafe&quot;');
    expect(svg).toContain('&lt;b&gt;Lane&lt;/b&gt; &amp; &quot;Gate&quot;');
    expect(svg).not.toContain('<b>Lane</b>');
  });
});
