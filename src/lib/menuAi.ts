import type { MenuDraftItem } from '@/types/onboarding';
import { isVertexConfigured, resolveVertexAuth } from '@/lib/gcpVertex';

export const GEMINI_MODEL = process.env.GEMINI_MENU_MODEL || 'gemini-2.5-flash-lite';
const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';
const MAX_ITEMS = 500;

interface Endpoint {
  url: string;
  headers: Record<string, string>;
}

export async function resolveMenuAiEndpoint(model: string, apiKey?: string): Promise<Endpoint> {
  if (isVertexConfigured()) {
    const { token, project, location } = await resolveVertexAuth();
    return {
      url: `https://${location}-aiplatform.googleapis.com/v1/projects/${project}/locations/${location}/publishers/google/models/${model}:generateContent`,
      headers: { Authorization: `Bearer ${token}` },
    };
  }
  if (!apiKey) throw new Error('GEMINI_API_KEY is not set on this machine.');
  return {
    url: `${API_BASE}/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
    headers: {},
  };
}

export function buildMenuPrompt(): string {
  return [
    'You are reading a photo of a restaurant menu. Extract every dish as JSON.',
    'Return ONLY JSON matching: {"items":[{"name":string,"price":number,"category":string,"isVeg":boolean,"description":string}]}',
    'Rules: price is a positive number (strip currency symbols); category is a short menu section',
    '(starters/main course/beverages/desserts style — invent a sensible one if unclear, never empty);',
    'isVeg is true for vegetarian dishes and false when meat/fish/egg is present; description is one short line or "".',
    'Multi-page/multi-photo menus are merged into one list. do not invent dishes not shown.',
  ].join(' ');
}

export function parseGeminiMenu(text: string): MenuDraftItem[] {
  const raw: unknown = JSON.parse(text);
  return normalizeGeminiItems(raw);
}

export function normalizeGeminiItems(raw: unknown): MenuDraftItem[] {
  if (!raw || typeof raw !== 'object') return [];
  const items = (raw as { items?: unknown }).items;
  if (!Array.isArray(items)) return [];
  const out: MenuDraftItem[] = [];
  for (const row of items) {
    if (out.length >= MAX_ITEMS) break;
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const name = typeof r.name === 'string' ? r.name.trim() : '';
    if (!name) continue;
    const price = typeof r.price === 'number' ? r.price : Number(String(r.price ?? '').replace(/[^\d.]/g, ''));
    if (!Number.isFinite(price) || price <= 0) continue;
    out.push({
      name,
      price: Math.round(price),
      category: typeof r.category === 'string' && r.category.trim() ? r.category.trim() : 'Other',
      isVeg: typeof r.isVeg === 'boolean' ? r.isVeg : true,
      description: typeof r.description === 'string' && r.description.trim() ? r.description.trim() : undefined,
    });
  }
  return out;
}

export async function extractMenuFromPhotos(opts: {
  apiKey?: string;
  model?: string;
  images: { mimeType: string; base64: string }[];
}): Promise<MenuDraftItem[]> {
  const model = opts.model || GEMINI_MODEL;
  const { url, headers } = await resolveMenuAiEndpoint(model, opts.apiKey);
  const parts: unknown[] = [{ text: buildMenuPrompt() }, ...opts.images.map((img) => ({
    inline_data: { mime_type: img.mimeType, data: img.base64 },
  }))];

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            items: {
              type: 'ARRAY',
              items: {
                type: 'OBJECT',
                properties: {
                  name: { type: 'STRING' },
                  price: { type: 'NUMBER' },
                  category: { type: 'STRING' },
                  isVeg: { type: 'BOOLEAN' },
                  description: { type: 'STRING' },
                },
                required: ['name', 'price', 'category', 'isVeg'],
              },
            },
          },
          required: ['items'],
        },
      },
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Gemini request failed (${res.status}): ${body.slice(0, 200)}`);
  }
  const data = (await res.json()) as {
    candidates?: { content?: { parts?: { text?: string }[] } }[];
  };
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) return [];
  try {
    return parseGeminiMenu(text);
  } catch {
    return [];
  }
}
