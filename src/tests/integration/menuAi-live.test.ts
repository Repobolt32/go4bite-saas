import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractMenuFromPhotos } from '@/lib/menuAi';
import { isVertexConfigured, resolveAdcPath } from '@/lib/gcpVertex';

const IMAGE = path.join(os.tmpdir(), 'menu-test.png');
const KNOWN_DISHES = ['Paneer Tikka', 'Dal Makhani', 'Butter Chicken', 'Masala Chai', 'Gulab Jamun'];

// Skips unless Vertex is configured and gcloud ADC + a menu image are on this machine.
const vertexReady = isVertexConfigured() && Boolean(resolveAdcPath()) && existsSync(IMAGE);

describe('live: photo -> menu via Vertex AI', () => {
  it.runIf(vertexReady)('extracts dishes from a real menu image', async () => {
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
