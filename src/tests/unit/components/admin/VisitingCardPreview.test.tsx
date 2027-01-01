import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { ComponentProps } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import QRCode from 'qrcode';
import VisitingCardPreview from '@/components/admin/VisitingCardPreview';
import { ToastProvider } from '@/components/ui/ToastProvider';

function renderPreview(props: ComponentProps<typeof VisitingCardPreview>) {
  return render(
    <ToastProvider>
      <VisitingCardPreview {...props} />
    </ToastProvider>,
  );
}

function previewUi(props: ComponentProps<typeof VisitingCardPreview>) {
  return (
    <ToastProvider>
      <VisitingCardPreview {...props} />
    </ToastProvider>
  );
}

const scaleMock = vi.fn();
const drawImageMock = vi.fn();
const getContextMock = vi.fn(() => ({
  scale: scaleMock,
  drawImage: drawImageMock,
}));
const toBlobMock = vi.fn((callback: BlobCallback) => {
  callback(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }));
});

let failImageLoad = false;
let imageSources: string[] = [];

class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;

  set src(value: string) {
    imageSources.push(value);
    queueMicrotask(() => {
      if (failImageLoad) this.onerror?.();
      else this.onload?.();
    });
  }
}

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
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    getContextMock as unknown as HTMLCanvasElement['getContext'],
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(toBlobMock);
  vi.stubGlobal('Image', FakeImage);
  failImageLoad = false;
  imageSources = [];
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('VisitingCardPreview', () => {
  it('renders business details and a QR whose payload links to the tenant storefront', () => {
    renderPreview({ profile: baseProfile, tenantSlug: 'spice-garden' });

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
    renderPreview({ profile: baseProfile });

    const qrSvg = screen.getByRole('img', { name: 'WhatsApp order QR' });
    const expectedMessage = "Hi Spice Garden, I'd like to order.";
    const expectedUrl = `https://wa.me/919123456780?text=${encodeURIComponent(expectedMessage)}`;
    expect(qrSvg.querySelector('path')?.getAttribute('d')).toBe(expectedQrPath(expectedUrl));
  });

  it('produces a different QR for another tenant slug', () => {
    const { rerender } = renderPreview({ profile: baseProfile, tenantSlug: 'spice-garden' });
    const pathA = screen
      .getByRole('img', { name: 'WhatsApp order QR' })
      .querySelector('path')
      ?.getAttribute('d');

    rerender(previewUi({ profile: baseProfile, tenantSlug: 'other-kitchen' }));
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
    const { rerender } = renderPreview({ profile: baseProfile, tenantSlug: 'spice-garden' });

    rerender(
      previewUi({
        profile: { ...baseProfile, name: 'New Name', visitingCardAddress: 'New Address' },
        tenantSlug: 'spice-garden',
      }),
    );
    expect(screen.getByText('New Name')).toBeInTheDocument();
    expect(screen.getByText('New Address')).toBeInTheDocument();

    rerender(
      previewUi({
        profile: { ...baseProfile, phone: '123' },
        tenantSlug: 'spice-garden',
      }),
    );
    expect(screen.queryByRole('img', { name: 'WhatsApp order QR' })).not.toBeInTheDocument();
    expect(screen.getByText(/Enter a valid 10-digit phone number to preview QR/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Download QR$/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Download QR \(SVG\)/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Download card/i })).toBeEnabled();
  });

  it('downloads the visiting card as a PNG rendered from a 1050x600 SVG containing the tenant QR', async () => {
    renderPreview({ profile: baseProfile, tenantSlug: 'spice-garden' });

    await act(async () => {
      screen.getByRole('button', { name: /Download card/i }).click();
    });

    await waitFor(() => expect(clickedLinks).toHaveLength(1));
    const svgBlob = createdBlobs.find((blob) => blob.type.startsWith('image/svg+xml'));
    expect(svgBlob).toBeDefined();
    const svg = await svgBlob!.text();
    expect(svg).toContain('width="1050"');
    expect(svg).toContain('height="600"');
    expect(svg).toContain('Spice Garden');
    expect(svg).toContain('+91 91234 56780');
    expect(svg).toContain('12 Temple Street');
    const expectedMessage =
      "Hi Spice Garden, I'd like to order from our website: https://orders.example.com/spice-garden";
    const expectedUrl = `https://wa.me/919123456780?text=${encodeURIComponent(expectedMessage)}`;
    expect(svg).toContain(expectedQrPath(expectedUrl).slice(0, 80));

    expect(imageSources).toHaveLength(1);
    expect(imageSources[0]).toMatch(/^blob:/);
    expect(scaleMock).toHaveBeenCalledWith(2, 2);
    expect(drawImageMock).toHaveBeenCalledWith(expect.anything(), 0, 0, 1050, 600);
    expect(clickedLinks[0].download).toBe('spice-garden-visiting-card.png');
    expect(createdBlobs.some((blob) => blob.type === 'image/png')).toBe(true);
    expect(screen.queryByText('Failed to render card SVG.')).not.toBeInTheDocument();
  });

  it('downloads the QR as PNG and SVG with matching filenames', async () => {
    renderPreview({ profile: baseProfile, tenantSlug: 'spice-garden' });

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
    failImageLoad = true;
    renderPreview({ profile: baseProfile, tenantSlug: 'spice-garden' });

    await act(async () => {
      screen.getByRole('button', { name: /Download card/i }).click();
    });

    expect(await screen.findByText('Failed to render card SVG.')).toBeInTheDocument();
    expect(clickedLinks).toHaveLength(0);
  });
});
