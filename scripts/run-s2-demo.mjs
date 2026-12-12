#!/usr/bin/env node
/**
 * S2 scripted demo / acceptance run.
 *
 * Runs the two-tenant rider tenancy suite plus the S2 proofs that live outside
 * it (pickup/dispatch, return handback/auto-close/penalty, and both owner
 * batch RPCs) with the verbose reporter, which prints one transcript line per
 * acceptance step, and tees the output to `.scratch/s2-demo-transcript.txt`.
 *
 * Safety: refuses to run unless the caller explicitly confirms the configured
 * database is a throwaway. Placeholder Supabase values are rejected, and the
 * run fails if any suite skips — a clean database must actually execute every
 * test. Never point the Supabase URL, service key, or SUPABASE_DB_URL at a live
 * deployment. The Next.js app used for manual checks stays on localhost.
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
const dbUrl = process.env.SUPABASE_DB_URL || '';

const placeholderKey =
  serviceKey === '' ||
  serviceKey === 'placeholder' ||
  serviceKey === 'test-secret-key' ||
  serviceKey === 'test-publishable-key';
const placeholderUrl =
  supabaseUrl === '' ||
  supabaseUrl.includes('your-project') ||
  /test\.supabase\.co/i.test(supabaseUrl);
const placeholderDbUrl = dbUrl === '' || dbUrl.includes('your-project');

const missing = [
  placeholderUrl ? 'NEXT_PUBLIC_SUPABASE_URL (a real throwaway project)' : '',
  placeholderKey ? 'SUPABASE_SECRET_KEY (or SUPABASE_SERVICE_ROLE_KEY)' : '',
  placeholderDbUrl ? 'SUPABASE_DB_URL' : '',
].filter(Boolean);

if (missing.length > 0) {
  console.error(
    [
      `The scripted demo cannot run against placeholder values; fix: ${missing.join(', ')}.`,
      'A skipped suite is not a demo — the transcript must show executed tests.',
    ].join('\n'),
  );
  process.exit(2);
}

const cwd = process.cwd();
const vitestBin = path.join(cwd, 'node_modules', 'vitest', 'vitest.mjs');
const transcriptDir = path.join(cwd, '.scratch');
const transcriptPath = path.join(transcriptDir, 's2-demo-transcript.txt');
mkdirSync(transcriptDir, { recursive: true });
const transcript = createWriteStream(transcriptPath, { flags: 'w' });

const filters = [
  'src/tests/integration/tenancy',
  'src/tests/integration/pickup-otp/rider-entered-pickup.live.test.ts',
  'src/tests/integration/lifecycle/return-handback-otp.live.test.ts',
  'src/tests/integration/join_batch_rpc.test.ts',
  'src/tests/integration/batch_held_pair_rpc.test.ts',
];

const child = spawn(
  process.execPath,
  [vitestBin, 'run', '--config', 'vitest.integration.config.ts', ...filters, '--reporter=verbose'],
  { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] },
);

let captured = '';

function record(chunk) {
  const text = chunk.toString();
  captured += text;
  process.stdout.write(chunk);
  transcript.write(chunk);
}

child.stdout.on('data', record);
child.stderr.on('data', record);

function stripAnsi(text) {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;]*m/g, '');
}

function assertNothingSkipped() {
  const summary = stripAnsi(captured);
  const testsLine = [...summary.matchAll(/^\s*Tests\s+(.+)$/gm)].at(-1)?.[1] ?? '';
  const filesLine = [...summary.matchAll(/^\s*Test Files\s+(.+)$/gm)].at(-1)?.[1] ?? '';

  if (!testsLine || !filesLine) {
    return 'no Vitest summary found — the suite did not run';
  }
  if (/skipped/i.test(testsLine) || /skipped/i.test(filesLine)) {
    return `the demo skipped tests (Tests: ${testsLine.trim()}; Files: ${filesLine.trim()}) — a skipped suite is not a pass`;
  }
  if (!/\d+\s+passed/.test(testsLine) || !/\d+\s+passed/.test(filesLine)) {
    return `no passing tests recorded (Tests: ${testsLine.trim()}; Files: ${filesLine.trim()})`;
  }
  return null;
}

let finished = false;

child.on('error', (error) => {
  if (finished) return;
  finished = true;
  console.error(`[demo:s2] failed to start Vitest: ${error.message}`);
  transcript.end(() => process.exit(1));
});

child.on('close', (code, signal) => {
  if (finished) return;
  finished = true;
  const skipProblem = assertNothingSkipped();
  transcript.end(() => {
    console.log(`\nTranscript written to ${path.relative(cwd, transcriptPath)}`);
    if (signal) {
      process.kill(process.pid, signal);
      return;
    }
    if (skipProblem) {
      console.error(`[demo:s2] ${skipProblem}`);
      process.exit(1);
    }
    process.exit(code ?? 1);
  });
});
