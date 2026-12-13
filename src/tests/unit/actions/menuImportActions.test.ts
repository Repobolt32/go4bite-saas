// @vitest-environment node
/**
 * S4-06: menu photo import was gated by the retired setup token and only used
 * by the legacy /setup form. It must now fail before any AI call, regardless
 * of environment or token.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const aiMocks = vi.hoisted(() => ({ extract: vi.fn() }));
vi.mock('@/lib/menuAi', () => ({ extractMenuFromPhotos: aiMocks.extract }));

import { extractMenuDraft } from '@/app/actions/menuImportActions';

const img = { mimeType: 'image/jpeg', base64: 'QUJD' };
let saved: Record<string, string | undefined>;
const KEYS = ['NODE_ENV', 'VERCEL', 'SETUP_TOKEN', 'GEMINI_API_KEY', 'GOOGLE_GENAI_USE_VERTEXAI'] as const;

beforeEach(() => {
  vi.clearAllMocks();
  saved = {};
  for (const k of KEYS) saved[k] = process.env[k];
  process.env.NODE_ENV = 'development';
  delete process.env.VERCEL;
  delete process.env.GOOGLE_GENAI_USE_VERTEXAI;
  process.env.SETUP_TOKEN = 'tok';
  process.env.GEMINI_API_KEY = 'g-key';
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('extractMenuDraft retirement', () => {
  it('always fails with a retirement error, even with a valid setup token and Gemini key', async () => {
    const r = await extractMenuDraft([img], 'tok');

    expect(r.success).toBe(false);
    expect(r.error).toMatch(/retired/i);
    expect(r.data).toBeUndefined();
  });

  it('performs no AI extraction', async () => {
    aiMocks.extract.mockResolvedValue([]);
    await extractMenuDraft([img, img], 'tok');
    expect(aiMocks.extract).not.toHaveBeenCalled();
  });
});
