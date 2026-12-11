#!/usr/bin/env node
/**
 * S1 scripted demo / acceptance run.
 *
 * Runs the live A-vs-B isolation + money-matrix suite with the verbose
 * reporter, which prints one transcript line per acceptance step, and tees the
 * output to `.scratch/s1-demo-transcript.txt`.
 *
 * Safety: refuses to run unless the caller explicitly confirms the configured
 * database is a throwaway. Never point SUPABASE_DB_URL at a live deployment.
 *
 * Usage:
 *   npm run demo:s1 -- --confirm-throwaway
 */
import { spawn } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const confirmed = args.includes('--confirm-throwaway') || process.env.S1_DEMO_CONFIRM === 'throwaway';

if (!confirmed) {
  console.error(
    [
      'Refusing to run the S1 demo without an explicit throwaway confirmation.',
      'Set SUPABASE_DB_URL (and NEXT_PUBLIC_SUPABASE_URL + SUPABASE_SECRET_KEY) to a',
      'throwaway project, then run:',
      '',
      '  npm run demo:s1 -- --confirm-throwaway',
      '',
      'Never point this at a live deployment.',
    ].join('\n'),
  );
  process.exit(2);
}

if (!process.env.SUPABASE_DB_URL) {
  console.error('SUPABASE_DB_URL is not set — the scripted demo cannot run.');
  process.exit(2);
}

const cwd = process.cwd();
const vitestBin = path.join(cwd, 'node_modules', 'vitest', 'vitest.mjs');
const transcriptDir = path.join(cwd, '.scratch');
const transcriptPath = path.join(transcriptDir, 's1-demo-transcript.txt');
mkdirSync(transcriptDir, { recursive: true });
const transcript = createWriteStream(transcriptPath, { flags: 'w' });

const child = spawn(
  process.execPath,
  [
    vitestBin,
    'run',
    '--config',
    'vitest.integration.config.ts',
    'src/tests/integration/tenancy/a-vs-b-isolation.live.test.ts',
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
  console.error(`[demo:s1] failed to start Vitest: ${error.message}`);
  transcript.end(() => process.exit(1));
});

child.on('exit', (code, signal) => {
  transcript.end(() => {
    console.log(`\nTranscript written to ${path.relative(cwd, transcriptPath)}`);
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 1);
  });
});
