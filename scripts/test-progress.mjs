import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';

function countTestFiles(dir) {
  let count = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(process.cwd(), full).split(path.sep).join('/');
    if (rel.includes('src/tests/integration') || rel.includes('src/tests/e2e')) continue;
    if (entry.isDirectory()) count += countTestFiles(full);
    else if (/\.test\.(ts|tsx)$/.test(entry.name)) count += 1;
  }
  return count;
}

const totalFiles = countTestFiles(path.join(process.cwd(), 'src'));
const seenFiles = new Set();
let testsSeen = 0;

const passthrough = process.argv.slice(2);
const hasReporter = passthrough.some((a) => a === '--reporter' || a.startsWith('--reporter='));
const args = ['run', ...(hasReporter ? [] : ['--reporter=verbose']), ...passthrough];
const vitestBin = path.join(process.cwd(), 'node_modules', 'vitest', 'vitest.mjs');

const child = spawn(process.execPath, [vitestBin, ...args], {
  cwd: process.cwd(),
  stdio: ['inherit', 'pipe', 'pipe'],
  env: process.env,
});

const resultLine = /([\w@./-]+\.test\.(?:ts|tsx))(?:\s+>)?.+?\s+\d+ms$/;

function handleLine(line) {
  const match = resultLine.exec(line);
  if (!match) return;
  seenFiles.add(match[1]);
  testsSeen += 1;
}

let buffer = '';
child.stdout.on('data', (chunk) => {
  const text = chunk.toString('utf8');
  process.stdout.write(text);
  buffer += text;
  const lines = buffer.split(/\r?\n/);
  buffer = lines.pop() ?? '';
  for (const line of lines) handleLine(line);
});

child.stderr.on('data', (chunk) => process.stderr.write(chunk));

const isTTY = process.stderr.isTTY;
let lastPrint = 0;
const timer = setInterval(() => {
  const pct = totalFiles === 0 ? 0 : Math.round((seenFiles.size / totalFiles) * 100);
  const status = `[progress] ${seenFiles.size}/${totalFiles} files (${pct}%), ~${testsSeen} tests`;
  const now = Date.now();
  if (isTTY) {
    process.stderr.write(`\r${status.padEnd(72)}`);
  } else if (now - lastPrint >= 30000) {
    process.stderr.write(`${status}\n`);
    lastPrint = now;
  }
}, 2000);

function finish(code) {
  clearInterval(timer);
  if (isTTY) process.stderr.write('\r' + ' '.repeat(72) + '\r');
  process.exit(code ?? 1);
}

child.on('close', (code) => finish(code));
process.on('SIGINT', () => child.kill('SIGINT'));
process.on('SIGTERM', () => child.kill('SIGTERM'));
