import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import QRCode from 'qrcode';
import VisitingCardPreview from '@/components/admin/VisitingCardPreview';

const toastPush = vi.hoisted(() => vi.fn());
const imageMocks = vi.hoisted(() => ({
  svgToPngBlob: vi.fn(),
}));

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: toastPush }),
}));

vi.mock('@/lib/visitingCardImage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/visitingCardImage')>();
  return { ...actual, svgToPngBlob: imageMocks.svgToPngBlob };
});

const baseProfile = {
  name: 'Spice Garden',
  phone: '9123456780',
  visitingCardAddress: '12 Temple Street\nBengaluru 560001',
  address: 'Default Street',
  city: 'Bengaluru',
  state: 'Karnataka',
  pincode: '560001',
};

function expectedQrPath(payload: string): string {
  const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const data = qr.modules.data;
  const quiet = 2;
  const parts: string[] = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (data[y * size + x]) parts.push(`M${x + quiet},${y + quiet}h1v1h-1z`);
    }
  }
  return parts.join('');
}

let clickedLinks: Array<{ download: string; href: string }> = [];
let createdBlobs: Blob[] = [];

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://orders.example.com/');
  clickedLinks = [];
  createdBlobs = [];
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn((blob: Blob) => {
      createdBlobs.push(blob);
      return `blob:mock-${createdBlobs.length}`;
    }),
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: vi.fn(),
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clickedLinks.push({ download: this.download, href: this.href });
  });
  imageMocks.svgToPngBlob.mockResolvedValue(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('VisitingCardPreview', () => {
  it('renders business details and a QR whose payload links to the tenant storefront', () => {
    render(<VisitingCardPreview profile={baseProfile} tenantSlug="spice-garden" />);

    expect(screen.getByText('Spice Garden')).toBeInTheDocument();
    expect(screen.getByText('+91 91234 56780')).toBeInTheDocument();
    expect(screen.getByText(/12 Temple Street/)).toBeInTheDocument();
    expect(screen.getByText(/12 Temple Street/).textContent).toBe(
      '12 Temple Street\nBengaluru 560001',
    );

    const qrSvg = screen.getByRole('img', { name: 'WhatsApp order QR' });
    const expectedMessage =
      "Hi Spice Garden, I'd like to order from our website: https://orders.example.com/spice-garden";
    const expectedUrl = `https://wa.me/919123456780?text=${encodeURIComponent(expectedMessage)}`;
    const expectedPath = expectedQrPath(expectedUrl);
    expect(qrSvg.querySelector('path')?.getAttribute('d')).toBe(expectedPath);
    const qr = QRCode.create(expectedUrl, { errorCorrectionLevel: 'M' });
    expect(qrSvg.getAttribute('viewBox')).toBe(`0 0 ${qr.modules.size + 4} ${qr.modules.size + 4}`);
  });

  it('never encodes the bare apex URL when no valid tenant slug is passed', () => {
    render(<VisitingCardPreview profile={baseProfile} />);

    const qrSvg = screen.getByRole('img', { name: 'WhatsApp order QR' });
    const expectedMessage = "Hi Spice Garden, I'd like to order.";
    const expectedUrl = `https://wa.me/919123456780?text=${encodeURIComponent(expectedMessage)}`;
    expect(qrSvg.querySelector('path')?.getAttribute('d')).toBe(expectedQrPath(expectedUrl));
  });

  it('produces a different QR for another tenant slug', () => {
    const { rerender } = render(
      <VisitingCardPreview profile={baseProfile} tenantSlug="spice-garden" />,
    );
    const pathA = screen
      .getByRole('img', { name: 'WhatsApp order QR' })
      .querySelector('path')
      ?.getAttribute('d');

    rerender(<VisitingCardPreview profile={baseProfile} tenantSlug="other-kitchen" />);
    const pathB = screen
      .getByRole('img', { name: 'WhatsApp order QR' })
      .querySelector('path')
      ?.getAttribute('d');

    expect(pathA).toBeTruthy();
    expect(pathB).toBeTruthy();
    expect(pathA).not.toBe(pathB);
    expect(pathA).not.toBe(
      expectedQrPath(
        `https://wa.me/919123456780?text=${encodeURIComponent("Hi Spice Garden, I'd like to order.")}`,
      ),
    );
  });

  it('updates live as profile fields change and shows the QR placeholder for an invalid phone', () => {
    const { rerender } = render(
      <VisitingCardPreview profile={baseProfile} tenantSlug="spice-garden" />,
    );

    rerender(
      <VisitingCardPreview
        profile={{ ...baseProfile, name: 'New Name', visitingCardAddress: 'New Address' }}
        tenantSlug="spice-garden"
      />,
    );
    expect(screen.getByText('New Name')).toBeInTheDocument();
    expect(screen.getByText('New Address')).toBeInTheDocument();

    rerender(
      <VisitingCardPreview
        profile={{ ...baseProfile, phone: '123' }}
        tenantSlug="spice-garden"
      />,
    );
    expect(screen.queryByRole('img', { name: 'WhatsApp order QR' })).not.toBeInTheDocument();
    expect(screen.getByText(/Enter a valid 10-digit phone number to preview QR/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Download QR$/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Download QR \(SVG\)/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Download card/i })).toBeEnabled();
  });

  it('downloads the visiting card as a PNG rendered from a 1050x600 SVG containing the tenant QR', async () => {
    render(<VisitingCardPreview profile={baseProfile} tenantSlug="spice-garden" />);

    await act(async () => {
      screen.getByRole('button', { name: /Download card/i }).click();
    });

    await waitFor(() => expect(imageMocks.svgToPngBlob).toHaveBeenCalledTimes(1));
    const [svg, width, height, pixelRatio] = imageMocks.svgToPngBlob.mock.calls[0] as [
      string,
      number,
      number,
      number,
    ];
    expect(width).toBe(1050);
    expect(height).toBe(600);
    expect(pixelRatio).toBe(2);
    expect(svg).toContain('width="1050"');
    expect(svg).toContain('height="600"');
    expect(svg).toContain('Spice Garden');
    expect(svg).toContain('+91 91234 56780');
    expect(svg).toContain('12 Temple Street');
    const expectedMessage =
      "Hi Spice Garden, I'd like to order from our website: https://orders.example.com/spice-garden";
    const expectedUrl = `https://wa.me/919123456780?text=${encodeURIComponent(expectedMessage)}`;
    expect(svg).toContain(expectedQrPath(expectedUrl).slice(0, 80));

    await waitFor(() => expect(clickedLinks).toHaveLength(1));
    expect(clickedLinks[0].download).toBe('spice-garden-visiting-card.png');
    expect(createdBlobs[0].type).toBe('image/png');
    expect(toastPush).not.toHaveBeenCalled();
  });

  it('downloads the QR as PNG and SVG with matching filenames', async () => {
    render(<VisitingCardPreview profile={baseProfile} tenantSlug="spice-garden" />);

    await act(async () => {
      screen.getByRole('button', { name: /^Download QR$/i }).click();
    });
    await waitFor(() => expect(clickedLinks).toHaveLength(1));
    expect(clickedLinks[0].download).toBe('spice-garden-whatsapp-qr.png');
    expect(createdBlobs[0].type).toBe('image/png');
    const pngBytes = new Uint8Array(await createdBlobs[0].arrayBuffer());
    expect(Array.from(pngBytes.slice(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);

    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Download QR$/i })).not.toBeDisabled(),
    );
    await act(async () => {
      screen.getByRole('button', { name: /Download QR \(SVG\)/i }).click();
    });
    await waitFor(() => expect(clickedLinks).toHaveLength(2));
    expect(clickedLinks[1].download).toBe('spice-garden-whatsapp-qr.svg');
    expect(createdBlobs[1].type).toBe('image/svg+xml');
    const svgText = await createdBlobs[1].text();
    expect(svgText).toContain('<svg');
  });

  it('shows an error toast and does not download when card export fails', async () => {
    imageMocks.svgToPngBlob.mockRejectedValueOnce(new Error('Canvas unavailable'));
    render(<VisitingCardPreview profile={baseProfile} tenantSlug="spice-garden" />);

    await act(async () => {
      screen.getByRole('button', { name: /Download card/i }).click();
    });

    await waitFor(() =>
      expect(toastPush).toHaveBeenCalledWith('Canvas unavailable', 'error'),
    );
    expect(clickedLinks).toHaveLength(0);
  });
});
