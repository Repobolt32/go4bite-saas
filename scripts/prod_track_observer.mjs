import { chromium } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

const ORDER_URL =
  process.argv[2] ||
  'https://go4bite.vercel.app/track/order/65d543ae-e9b5-4831-9a6d-b9906d3aaa80';
const OUT_DIR = 'C:\\Users\\iamku\\AppData\\Local\\Temp\\opencode\\track-shots';
const INTERVAL_MS = 15000;
const MAX_MIN = Number(process.argv[3] || 40);
fs.mkdirSync(OUT_DIR, { recursive: true });

const ts = () => new Date().toISOString().slice(11, 19);
const log = (...a) => console.log(`[${ts()}]`, ...a);

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 420, height: 900 } });

page.on('console', (m) => {
  const t = m.text();
  if (m.type() === 'error' || /error|failed|realtime|subscribe|channel/i.test(t)) {
    log('PAGE-CONSOLE', m.type(), t.slice(0, 200));
  }
});
page.on('pageerror', (e) => log('PAGE-ERROR', String(e).slice(0, 300)));
page.on('websocket', (ws) => {
  log('WS OPEN', ws.url().slice(0, 80));
  ws.on('close', () => log('WS CLOSE', ws.url().slice(0, 80)));
});

log('Opening', ORDER_URL);
await page.goto(ORDER_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
log('Loaded. Title:', await page.title());

const deadline = Date.now() + MAX_MIN * 60000;
let i = 0;
let prev = '';
while (Date.now() < deadline) {
  i += 1;
  let text = '';
  try {
    text = await page.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 1200));
  } catch (e) {
    log('eval failed:', e.message.slice(0, 120));
  }
  const etaMatch = text.match(/Food Arriving In?\s*([\d]+|Soon)/i) || text.match(/(\d+)\s*Mins/i);
  const staleMatch = text.match(/LOCATION UPDATED (\d+) MIN AGO/i);
  const syncMatch = text.match(/Live Sync:?\s*(Active|Reconnecting[^ ]*)/i);
  const statusMatches = ['CONFIRMED', 'COOKING', 'READY', 'OUT FOR DELIVERY', 'DELIVERED', 'CANCELLED'].filter((s) =>
    text.includes(s),
  );
  const line = `eta=${etaMatch ? etaMatch[1] : '?'} stale=${staleMatch ? staleMatch[1] + 'min' : 'no'} sync=${syncMatch ? syncMatch[1] : '?'} chips=[${statusMatches.join(',')}]`;
  if (line !== prev) {
    log('STATE', line);
    prev = line;
  } else if (i % 8 === 0) {
    log('STATE(unchanged)', line);
  }
  if (i % 2 === 0) {
    const f = path.join(OUT_DIR, `shot-${String(i).padStart(3, '0')}.png`);
    try {
      await page.screenshot({ path: f });
      log('SHOT', f);
    } catch (e) {
      log('shot failed', e.message.slice(0, 120));
    }
  }
  await page.waitForTimeout(INTERVAL_MS);
}

await browser.close();
log('observer done');
