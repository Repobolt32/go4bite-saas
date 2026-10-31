import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const aiMocks = vi.hoisted(() => ({ extract: vi.fn() }));
vi.mock('@/lib/menuAi', () => ({ extractMenuFromPhotos: aiMocks.extract }));
vi.mock('@/lib/rateLimit', () => ({ rateLimit: vi.fn(() => ({ allowed: true })) }));
vi.mock('next/headers', () => ({ headers: vi.fn(async () => ({ get: () => null })) }));

import { extractMenuDraft } from '@/app/actions/menuImportActions';

const img = { mimeType: 'image/jpeg', base64: 'QUJD' };
let saved: Record<string, string | undefined>;
const KEYS = ['NODE_ENV', 'VERCEL', 'SETUP_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI'] as const;

beforeEach(() => {
  vi.clearAllMocks();
  saved = {}; for (const k of KEYS) saved[k] = process.env[k];
  process.env.NODE_ENV = 'development';
  delete process.env.VERCEL;
  delete process.env.GOOGLE_GENAI_USE_VERTEXAI;
  process.env.SETUP_TOKEN = 'tok';
  process.env.GEMINI_API_KEY = 'g-key';
});
afterEach(() => { for (const k of KEYS) { saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]); } });

describe('extractMenuDraft', () => {
  it('rejects when setup is disabled', async () => {
    process.env.NODE_ENV = 'production';
    const r = await extractMenuDraft([img], 'tok');
    expect(r.success).toBe(false);
  });
  it('rejects wrong token', async () => {
    const r = await extractMenuDraft([img], 'wrong');
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/token/i);
  });
  it('rejects zero or >4 images', async () => {
    expect((await extractMenuDraft([], 'tok')).success).toBe(false);
    expect((await extractMenuDraft(Array(5).fill(img), 'tok')).success).toBe(false);
  });
  it('rejects an oversized image (base64 > 6_000_000 chars)', async () => {
    const big = { mimeType: 'image/jpeg', base64: 'A'.repeat(6_000_001) };
    const r = await extractMenuDraft([big], 'tok');
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/too large/i);
  });
  it('rejects when GEMINI_API_KEY is missing', async () => {
    delete process.env.GEMINI_API_KEY;
    const r = await extractMenuDraft([img], 'tok');
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/GEMINI_API_KEY/);
  });
  it('proceeds without GEMINI_API_KEY when Vertex AI is enabled', async () => {
    delete process.env.GEMINI_API_KEY;
    process.env.GOOGLE_GENAI_USE_VERTEXAI = 'true';
    aiMocks.extract.mockResolvedValue([]);
    const r = await extractMenuDraft([img], 'tok');
    expect(r.success).toBe(true);
    expect(aiMocks.extract).toHaveBeenCalledOnce();
  });
  it('returns the parsed draft', async () => {
    aiMocks.extract.mockResolvedValue([{ name: 'Idli', price: 90, category: 'Starters', isVeg: true }]);
    const r = await extractMenuDraft([img, img], 'tok');
    expect(r.success).toBe(true);
    expect(r.data).toHaveLength(1);
    expect(aiMocks.extract).toHaveBeenCalledWith(expect.objectContaining({ apiKey: 'g-key' }));
  });
  it('maps extraction failure to a friendly error', async () => {
    aiMocks.extract.mockRejectedValue(new Error('Gemini request failed (429): slow down'));
    const r = await extractMenuDraft([img], 'tok');
    expect(r.success).toBe(false);
    expect(r.error).toContain('429');
  });
});
