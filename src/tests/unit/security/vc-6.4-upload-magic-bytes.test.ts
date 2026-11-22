// @vitest-environment node
/**
 * VC-6.4 — uploaded content must be a real raster image, judged by bytes.
 * The client-supplied MIME type and filename are attacker-controlled; a PDF,
 * SVG or HTML polyglot labelled image/png must never reach storage.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  upload: vi.fn(),
  from: vi.fn(),
  verifyAdminSession: vi.fn(),
}));

vi.mock('@/lib/supabaseAdmin', () => ({
  supabaseAdmin: { storage: { from: mocks.from } },
}));
vi.mock('@/lib/tenant', () => ({
  requireTenantId: vi.fn(async () => 'tenant-a'),
  TenantResolutionError: class TenantResolutionError extends Error {},
}));
vi.mock('@/lib/auth', () => ({
  verifyAdminSession: mocks.verifyAdminSession,
}));

import { uploadDishImage } from '@/app/actions/adminActions';
import { detectImageType } from '@/lib/imageSignature';

const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n', 'utf8');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
const HTML = Buffer.from('<html><body><script>alert(1)</script></body></html>', 'utf8');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x1a, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.from([0, 0, 0, 0])]);
const AVIF = Buffer.concat([
  Buffer.from([0, 0, 0, 0x1c]),
  Buffer.from('ftypavif'),
  Buffer.from([0, 0, 0, 0]),
  Buffer.from('avifmif1miaf'),
]);

function form(file: Buffer, name: string, type: string) {
  const fd = new FormData();
  fd.set('file', new File([new Uint8Array(file)], name, { type }));
  return fd;
}

describe('VC-6.4 upload magic-byte validation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.verifyAdminSession.mockResolvedValue({ success: true });
    mocks.upload.mockResolvedValue({ error: null });
    mocks.from.mockReturnValue({
      upload: mocks.upload,
      getPublicUrl: vi.fn(() => ({ data: { publicUrl: 'https://cdn.example/dish' } })),
    });
  });

  it('detects only real raster signature bytes', () => {
    expect(detectImageType(PNG)).toBe('image/png');
    expect(detectImageType(JPEG)).toBe('image/jpeg');
    expect(detectImageType(WEBP)).toBe('image/webp');
    expect(detectImageType(AVIF)).toBe('image/avif');
    expect(detectImageType(PDF)).toBeNull();
    expect(detectImageType(SVG)).toBeNull();
    expect(detectImageType(HTML)).toBeNull();
  });

  it('rejects %PDF bytes labelled image/png before storage', async () => {
    const result = await uploadDishImage(form(PDF, 'menu.png', 'image/png'));
    expect(result.success).toBe(false);
    expect(result.error ?? '').toMatch(/image|file type/i);
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('rejects SVG and HTML polyglots even when labelled as images', async () => {
    const svg = await uploadDishImage(form(SVG, 'dish.png', 'image/png'));
    const html = await uploadDishImage(form(HTML, 'dish.jpg', 'image/jpeg'));
    expect(svg.success).toBe(false);
    expect(html.success).toBe(false);
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('rejects non-allowlisted filename extensions even with valid raster bytes', async () => {
    const svgName = await uploadDishImage(form(PNG, 'payload.svg', 'image/png'));
    const htmlName = await uploadDishImage(form(PNG, 'payload.html', 'image/png'));
    expect(svgName.success).toBe(false);
    expect(htmlName.success).toBe(false);
    expect(mocks.upload).not.toHaveBeenCalled();
  });

  it('stores a valid PNG with a server-derived type and extension', async () => {
    const result = await uploadDishImage(form(PNG, 'photo.png', 'image/png'));
    expect(result.success).toBe(true);
    expect(mocks.upload).toHaveBeenCalledTimes(1);

    const [path, buffer, options] = mocks.upload.mock.calls[0] as [string, Buffer, Record<string, unknown>];
    expect(path).toMatch(/^tenant-a\/[a-z0-9]+-\d+\.png$/);
    expect(options.contentType).toBe('image/png');
    expect(Buffer.isBuffer(buffer)).toBe(true);
  });

  it('uses the detected type, not the declared one, for JPEG bytes', async () => {
    const result = await uploadDishImage(form(JPEG, 'photo.jpeg', 'image/jpeg'));
    expect(result.success).toBe(true);
    const [path, , options] = mocks.upload.mock.calls[0] as [string, Buffer, Record<string, unknown>];
    expect(path).toMatch(/\.jpg$/);
    expect(options.contentType).toBe('image/jpeg');
  });
});
