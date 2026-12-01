#!/usr/bin/env node
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const failures = [];

const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
const crons = Array.isArray(vercel.crons) ? vercel.crons : [];
const scheduled = new Set(crons.map((c) => c.path));

for (const path of [
  '/api/cron/recover-refunds',
  '/api/cron/reconcile-payments',
  '/api/cron/returns-sla',
  '/api/cron/reconcile-webhook-events',
  '/api/cron/whatsapp-outbox',
]) {
  if (!scheduled.has(path)) {
    failures.push(`vercel.json is missing a cron entry for ${path}`);
    continue;
  }
  const entry = crons.find((c) => c.path === path);
  if (!entry.schedule || entry.schedule.trim() === '') {
    failures.push(`cron entry for ${path} has no schedule`);
  }
  const route = join(root, 'src/app', `${path.replace(/^\/api\//, 'api/')}`, 'route.ts');
  if (!existsSync(route)) {
    failures.push(`route file missing for ${path}: ${route}`);
    continue;
  }
  const source = readFileSync(route, 'utf8');
  if (!source.includes('checkCronAuth')) failures.push(`${path} does not call checkCronAuth`);
  if (!source.includes('recordCronHeartbeat')) failures.push(`${path} does not record a heartbeat`);
}

const authSource = readFileSync(join(root, 'src/lib/cronAuth.ts'), 'utf8');
if (!/authorization/i.test(authSource) || !/Bearer/.test(authSource)) {
  failures.push('cronAuth does not accept the Vercel Authorization: Bearer header');
}

const docs = readFileSync(join(root, 'docs/DEPLOYMENT.md'), 'utf8');
if (!docs.includes('cron_heartbeats')) {
  failures.push('docs/DEPLOYMENT.md does not document checking cron_heartbeats');
}

if (failures.length > 0) {
  console.error('Scheduler verification FAILED:');
  for (const failure of failures) console.error(` - ${failure}`);
  process.exit(1);
}

console.log('Scheduler verification OK:');
for (const cron of crons) console.log(` - ${cron.schedule}  ${cron.path}`);
