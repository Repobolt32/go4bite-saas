#!/usr/bin/env node
/**
 * Run Vitest with a normalized working-directory drive-letter casing.
 *
 * Vitest 4 on Windows can load two copies of its own runtime when the drive
 * letter casing of process.cwd() differs from the casing used in resolved
 * module paths (for example, Git Bash reports `e:\...` while Vite resolves
 * `E:\...`). Every suite then fails with "Vitest failed to find the runner" /
 * "Cannot read properties of undefined (reading 'config')" — after paying the
 * full per-file startup cost.
 *
 * See https://github.com/vitest-dev/vitest/issues/11872
 *
 * Usage: node scripts/run-vitest.mjs [vitest arguments...]
 */
import { spawn } from 'node:child_process';
import path from 'node:path';

function normalizeCwdCasing() {
  const cwd = process.cwd();
  const normalized = path.parse(cwd).root.charAt(0).toUpperCase() + cwd.slice(1);
  if (normalized === cwd) return cwd;
  try {
    process.chdir(normalized);
  } catch {
    // If the normalized path is not reachable, keep the original cwd. Vitest
    // may still work; this guard must never be the reason a run fails.
  }
  return process.cwd();
}

const cwd = normalizeCwdCasing();
const vitestBin = path.join(cwd, 'node_modules', 'vitest', 'vitest.mjs');

const child = spawn(process.execPath, [vitestBin, ...process.argv.slice(2)], {
  cwd,
  stdio: 'inherit',
  env: process.env,
});

child.on('error', (error) => {
  console.error(`[run-vitest] failed to start Vitest: ${error.message}`);
  process.exit(1);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 1);
});
