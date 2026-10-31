import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const FORBIDDEN_LITERALS = [
  ['91', '9876543210'].join(''),
  ['98765', '43210'].join(' '),
  ['Ga', 'ya'].join(''),
  ['goo', 'drest-claude'].join(''),
];

const SCAN_DIRS = ['src', 'electron', 'config'];

const ALLOWLIST_FILES = new Set([
  path.normalize('src/tests/unit/template-drift.test.ts'),
  path.normalize('src/tests/unit/lib/electronConfig.test.ts'),
  path.normalize('src/tests/unit/hooks/useBackgroundLocation.test.tsx'),
  path.normalize('src/components/OrderTracker.test.tsx'),
  path.normalize('src/tests/unit/migrations/ordersRestaurantId.test.ts'),
  path.normalize('src/tests/unit/migrations/dishRatings.test.ts'),
  path.normalize('src/tests/unit/migrations/ratingThreshold.test.ts'),
  path.normalize('src/tests/unit/actions/restaurantProfileActions.test.ts'),
]);

function walkDir(dir: string, fileList: string[] = []): string[] {
  if (!fs.existsSync(dir)) return fileList;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === '.git') {
        continue;
      }
      walkDir(fullPath, fileList);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name);
      if (['.ts', '.tsx', '.js', '.jsx', '.json', '.html', '.css', '.sql'].includes(ext)) {
        fileList.push(fullPath);
      }
    }
  }
  return fileList;
}

export function findForbiddenDrift(targetDirs: string[] = SCAN_DIRS): Array<{ file: string; line: number; literal: string; text: string }> {
  const root = process.cwd();
  const violations: Array<{ file: string; line: number; literal: string; text: string }> = [];

  for (const scanDir of targetDirs) {
    const fullDir = path.resolve(root, scanDir);
    const files = walkDir(fullDir);

    for (const filePath of files) {
      const relPath = path.normalize(path.relative(root, filePath));
      if (ALLOWLIST_FILES.has(relPath)) continue;

      const content = fs.readFileSync(filePath, 'utf8');
      const lines = content.split('\n');

      for (let i = 0; i < lines.length; i++) {
        const lineText = lines[i];
        for (const literal of FORBIDDEN_LITERALS) {
          if (lineText.includes(literal)) {
            violations.push({
              file: relPath,
              line: i + 1,
              literal,
              text: lineText.trim(),
            });
          }
        }
      }
    }
  }

  return violations;
}

describe('TEMPLATE-DRIFT: forbidden brand & legacy strings gate', () => {
  it('walks src/, electron/, config/ and finds 0 occurrences of forbidden literals', () => {
    const violations = findForbiddenDrift();
    expect(violations).toEqual([]);
  });

  it('detects violations when a forbidden literal is present', () => {
    const testContent = 'const city = "' + ['Ga', 'ya'].join('') + '";';
    const matches = FORBIDDEN_LITERALS.filter((lit) => testContent.includes(lit));
    expect(matches).toContain(['Ga', 'ya'].join(''));
  });
});
