import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const SRC_ROOT = join(process.cwd(), 'src');

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

const rel = (p: string) => p.replaceAll('\\', '/');

const isSourceFile = (p: string) => /\.(ts|tsx)$/.test(p);
const isTestFile = (p: string) => p.includes('/src/tests/') || p.includes('.test.');
const isUiFile = (p: string) =>
  isSourceFile(p) &&
  !isTestFile(p) &&
  (p.includes('/src/components/') || p.includes('/src/app/'));

describe('BUG-024 UI gates (dead component + never-occurring status literal)', () => {
  it('OrdersDashboardClient is deleted: no source file in src/ defines or imports it', () => {
    const offenders = walkFiles(SRC_ROOT)
      .map(rel)
      .filter((p) => !isTestFile(p))
      .filter((p) => p.includes('OrdersDashboardClient') || /OrdersDashboardClient/.test(readFileSync(p, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('UI code never references the placed status literal (statuses come from the shared domain type)', () => {
    const offenders = walkFiles(SRC_ROOT)
      .map(rel)
      .filter(isUiFile)
      .filter((p) => /'placed'/.test(readFileSync(p, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
