import { test, expect } from '@playwright/test';

test('rider push assets are served', async ({ request }) => {
  const sw = await request.get('/sw.js');
  expect(sw.status()).toBe(200);
  expect((await sw.text())).toContain('notificationclick');

  const manifest = await request.get('/manifest.webmanifest');
  expect(manifest.status()).toBe(200);
  const manifestJson = (await manifest.json()) as { icons: unknown[] };
  expect(Array.isArray(manifestJson.icons)).toBe(true);
});
