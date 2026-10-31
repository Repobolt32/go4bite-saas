import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildMenuPrompt, parseGeminiMenu, normalizeGeminiItems, extractMenuFromPhotos } from '@/lib/menuAi';
import { resetVertexTokenCache } from '@/lib/gcpVertex';

const ENV_KEYS = ['GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_CLOUD_PROJECT', 'GOOGLE_CLOUD_LOCATION', 'GOOGLE_APPLICATION_CREDENTIALS'] as const;
let savedEnv: Record<string, string | undefined>;
let adcDir: string | null = null;

beforeEach(() => {
  savedEnv = {};
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  resetVertexTokenCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  if (adcDir) { rmSync(adcDir, { recursive: true, force: true }); adcDir = null; }
});

function writeAdc(): void {
  adcDir = mkdtempSync(path.join(tmpdir(), 'menuai-adc-'));
  const file = path.join(adcDir, 'adc.json');
  writeFileSync(file, JSON.stringify({
    type: 'authorized_user', client_id: 'cid', client_secret: 'csec', refresh_token: 'rtok', quota_project_id: 'quota-proj',
  }));
  process.env.GOOGLE_APPLICATION_CREDENTIALS = file;
}

describe('buildMenuPrompt', () => {
  it('demands strict JSON with price/category/veg fields', () => {
    const p = buildMenuPrompt();
    expect(p).toContain('JSON');
    expect(p).toContain('price');
    expect(p).toContain('category');
    expect(p).toContain('isVeg');
    expect(p).toContain('do not invent');
  });
});

describe('parseGeminiMenu', () => {
  it('parses a valid payload', () => {
    const items = parseGeminiMenu(JSON.stringify({
      items: [{ name: 'Paneer Tikka', price: 220, category: 'Starters', isVeg: true }],
    }));
    expect(items).toEqual([{ name: 'Paneer Tikka', price: 220, category: 'Starters', isVeg: true, description: undefined }]);
  });
  it('throws on non-JSON', () => expect(() => parseGeminiMenu('not json')).toThrow());
});

describe('normalizeGeminiItems', () => {
  it('drops rows without a name or with a non-positive price', () => {
    const out = normalizeGeminiItems({ items: [
      { name: 'Dal Makhani', price: 240, category: 'Main Course', isVeg: true },
      { name: '', price: 100, category: 'X', isVeg: true },
      { name: 'No Price', price: 'free', category: 'X', isVeg: true },
    ] });
    expect(out).toHaveLength(1);
    expect(out[0].name).toBe('Dal Makhani');
  });
  it('coerces numeric strings and defaults category/isVeg', () => {
    const out = normalizeGeminiItems({ items: [{ name: 'Chaas', price: '40', category: '', isVeg: undefined }] });
    expect(out[0]).toMatchObject({ price: 40, category: 'Other', isVeg: true });
  });
  it('returns [] for garbage input', () => {
    expect(normalizeGeminiItems(null)).toEqual([]);
    expect(normalizeGeminiItems({ items: 'nope' })).toEqual([]);
  });
  it('caps at 500 items', () => {
    const items = Array.from({ length: 600 }, (_, i) => ({ name: `Item ${i}`, price: 10, category: 'C', isVeg: true }));
    expect(normalizeGeminiItems({ items })).toHaveLength(500);
  });
});

describe('extractMenuFromPhotos', () => {
  it('posts inline_data parts + parses the candidate text', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify({ items: [{ name: 'Idli', price: 90, category: 'Starters', isVeg: true }] }) }] } }] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const out = await extractMenuFromPhotos({
      apiKey: 'k', images: [{ mimeType: 'image/jpeg', base64: 'AAA' }, { mimeType: 'image/png', base64: 'BBB' }],
    });

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain('gemini-2.5-flash-lite');
    expect(url).toContain('key=k');
    const body = JSON.parse(init.body);
    const parts = body.contents[0].parts;
    expect(parts.filter((p: { inline_data?: unknown }) => p.inline_data).length).toBe(2);
    expect(out[0].name).toBe('Idli');
  });

  it('throws on non-OK response with status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 429, text: async () => 'rate limited' }));
    await expect(extractMenuFromPhotos({ apiKey: 'k', images: [{ mimeType: 'image/jpeg', base64: 'A' }] }))
      .rejects.toThrow(/429/);
  });

  it('returns [] when the model returns no candidates', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ candidates: [] }) }));
    expect(await extractMenuFromPhotos({ apiKey: 'k', images: [{ mimeType: 'image/jpeg', base64: 'A' }] })).toEqual([]);
  });

  it('throws when no API key is given and Vertex is not enabled', async () => {
    await expect(extractMenuFromPhotos({ images: [{ mimeType: 'image/jpeg', base64: 'A' }] }))
      .rejects.toThrow(/GEMINI_API_KEY/);
  });

  it('posts to Vertex AI with an OAuth bearer token when Vertex is enabled', async () => {
    process.env.GOOGLE_GENAI_USE_VERTEXAI = 'true';
    process.env.GOOGLE_CLOUD_PROJECT = 'proj-v';
    process.env.GOOGLE_CLOUD_LOCATION = 'europe-west4';
    writeAdc();

    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: true, json: async () => ({ access_token: 'va', expires_in: 3600 }) })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: JSON.stringify({ items: [{ name: 'Dosa', price: 80, category: 'Main', isVeg: true }] }) }] } }],
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    const out = await extractMenuFromPhotos({ images: [{ mimeType: 'image/jpeg', base64: 'AAA' }] });

    expect(out[0]).toMatchObject({ name: 'Dosa', price: 80 });
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toBe('https://europe-west4-aiplatform.googleapis.com/v1/projects/proj-v/locations/europe-west4/publishers/google/models/gemini-2.5-flash-lite:generateContent');
    expect(init.headers.Authorization).toBe('Bearer va');
    expect(JSON.parse(init.body).contents[0].role).toBe('user');
  });
});
