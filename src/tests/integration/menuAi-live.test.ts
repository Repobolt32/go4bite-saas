import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractMenuFromPhotos } from '@/lib/menuAi';
import { isVertexConfigured, resolveAdcPath } from '@/lib/gcpVertex';

const IMAGE = path.join(os.tmpdir(), 'menu-test.png');
const KNOWN_DISHES = ['Paneer Tikka', 'Dal Makhani', 'Butter Chicken', 'Masala Chai', 'Gulab Jamun'];

// Manual provider probe: opt in with RUN_LIVE_MENU_AI=1 on a machine with
// Vertex AI configured, gcloud ADC, and a real menu image at IMAGE. It is not
// part of the automated integration suite and must never call Vertex by default.
const liveRequested = process.env.RUN_LIVE_MENU_AI === '1';
const vertexReady = isVertexConfigured() && Boolean(resolveAdcPath()) && existsSync(IMAGE);
if (liveRequested && !vertexReady) {
  throw new Error(
    'RUN_LIVE_MENU_AI=1 requires GOOGLE_GENAI_USE_VERTEXAI=true, gcloud ADC, and a menu image at ' + IMAGE,
  );
}

describe.skipIf(!liveRequested)('live: photo -> menu via Vertex AI', () => {
  it('extracts dishes from a real menu image', async () => {
    const png = readFileSync(IMAGE);

    const items = await extractMenuFromPhotos({
      images: [{ mimeType: 'image/png', base64: png.toString('base64') }],
    });

    console.log(`EXTRACTED ${items.length} items:\n${JSON.stringify(items, null, 2)}`);
    expect(items.length).toBeGreaterThanOrEqual(3);
    expect(items.every((i) => i.name && i.price > 0 && i.category)).toBe(true);
    expect(items.some((i) => KNOWN_DISHES.includes(i.name))).toBe(true);
  }, 120_000);
});
