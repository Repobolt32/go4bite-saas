#!/usr/bin/env node
/**
 * S2 scripted demo / acceptance run.
 *
 * Runs the two-tenant rider tenancy suite (membership/join codes, offers and
 * solo accept, pickup and dispatch, delivery pay-once, location/push, delivery
 * rate, plus the A-vs-B stage-2/3 money, owner UTF, settlement, and batching
 * sections) with the verbose reporter, which prints one transcript line per
 * acceptance step, and tees the output to `.scratch/s2-demo-transcript.txt`.
 *
 * Safety: refuses to run unless the caller explicitly confirms the configured
 * database is a throwaway. Never point the Supabase URL, service key, or
 * SUPABASE_DB_URL at a live deployment. The Next.js app used for manual checks
 * stays on localhost.
 *
 * Usage:
 *   npm run demo:s2 -- --confirm-throwaway
 */
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const confirmed =
  args.includes('--confirm-throwaway') || process.env.S2_DEMO_CONFIRM === 'throwaway';

if (!confirmed) {
  console.error(
    [
      'Refusing to run the S2 demo without an explicit throwaway confirmation.',
      'Set NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY)',
      'and SUPABASE_DB_URL to a throwaway project, then run:',
      '',
      '  npm run demo:s2 -- --confirm-throwaway',
      '',
      'Never point this at a live deployment.',
    ].join('\n'),
  );
  process.exit(2);
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const serviceKey =
  process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const missing = [
  !supabaseUrl ? 'NEXT_PUBLIC_SUPABASE_URL' : '',
  !serviceKey ? 'SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY)' : '',
  !process.env.SUPABASE_DB_URL ? 'SUPABASE_DB_URL' : '',
].filter(Boolean);

if (missing.length > 0) {
  console.error(`The scripted demo cannot run; missing: ${missing.join(', ')}.`);
  process.exit(2);
}

const cwd = process.cwd();
const vitestBin = path.join(cwd, 'node_modules', 'vitest', 'vitest.mjs');
const transcriptDir = path.join(cwd, '.scratch');
const transcriptPath = path.join(transcriptDir, 's2-demo-transcript.txt');
mkdirSync(transcriptDir, { recursive: true });
const transcript = createWriteStream(transcriptPath, { flags: 'w' });

const child = spawn(
  process.execPath,
  [
    vitestBin,
    'run',
    '--config',
    'vitest.integration.config.ts',
    'src/tests/integration/tenancy',
    '--reporter=verbose',
  ],
  { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] },
);

child.stdout.on('data', (chunk) => {
  process.stdout.write(chunk);
  transcript.write(chunk);
});
child.stderr.on('data', (chunk) => {
  process.stderr.write(chunk);
  transcript.write(chunk);
});

child.on('error', (error) => {
  console.error(`[demo:s2] failed to start Vitest: ${error.message}`);
  transcript.end(() => process.exit(1));
});

child.on('exit', (code, signal) => {
  transcript.end(() => {
    console.log(`\nTranscript written to ${path.relative(cwd, transcriptPath)}`);
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 1);
  });
});
