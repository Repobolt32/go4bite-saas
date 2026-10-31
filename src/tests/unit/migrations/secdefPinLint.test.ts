import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MIGRATIONS_DIR = join(process.cwd(), 'supabase', 'migrations');

type Unpinned = { file: string; name: string };

// Lint gate: a SECURITY DEFINER function created in a migration must either
// pin search_path in its own CREATE header, or be pinned by an ALTER FUNCTION
// ... SET search_path somewhere in the migrations directory.
function findUnpinnedSecdef(
  sql: string,
  pinnedByAlter: ReadonlySet<string>,
): Array<{ name: string }> {
  const unpinned: Array<{ name: string }> = [];
  const seen = new Set<string>();
  const createRe =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?(\w+)\s*\([^)]*\)/gi;
  const matches = [...sql.matchAll(createRe)];
  for (let i = 0; i < matches.length; i++) {
    const m = matches[i];
    const name = m[1];
    if (seen.has(name)) continue;
    const headerStart = m.index! + m[0].length;
    const rest = sql.slice(headerStart);
    const asIdx = rest.search(/AS\s+\$\$/i);
    const header = sql.slice(headerStart, asIdx >= 0 ? headerStart + asIdx : sql.length);
    if (
      /SECURITY\s+DEFINER/i.test(header) &&
      !/SET\s+search_path/i.test(header) &&
      !pinnedByAlter.has(name)
    ) {
      seen.add(name);
      unpinned.push({ name });
    }
  }
  return unpinned;
}

function readMigrations(): Array<{ file: string; sql: string }> {
  return readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .map((file) => ({
      file,
      sql: readFileSync(join(MIGRATIONS_DIR, file), 'utf8'),
    }));
}

describe('BUG-019 — migration lint gate: every SECURITY DEFINER has a search_path pin', () => {
  describe('gate logic (fixtures)', () => {
    it('flags a SECURITY DEFINER created without any pin', () => {
      const fixture = `CREATE OR REPLACE FUNCTION public.bad_fn()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
AS $$ BEGIN END $$;`;
      expect(findUnpinnedSecdef(fixture, new Set())).toEqual([
        { name: 'bad_fn' },
      ]);
    });

    it('does not flag a SECURITY DEFINER pinned in its own CREATE header', () => {
      const fixture = `CREATE OR REPLACE FUNCTION public.good_fn()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public
AS $$ BEGIN END $$;`;
      expect(findUnpinnedSecdef(fixture, new Set())).toEqual([]);
    });

    it('does not flag a SECURITY DEFINER pinned by an ALTER elsewhere', () => {
      const fixture = `CREATE OR REPLACE FUNCTION public.pinned_later()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER
AS $$ BEGIN END $$;`;
      expect(
        findUnpinnedSecdef(fixture, new Set(['pinned_later'])),
      ).toEqual([]);
    });

    it('ignores non-SECURITY-DEFINER functions', () => {
      const fixture = `CREATE OR REPLACE FUNCTION public.plain_fn()
RETURNS void LANGUAGE plpgsql STABLE
AS $$ BEGIN END $$;`;
      expect(findUnpinnedSecdef(fixture, new Set())).toEqual([]);
    });
  });

  it('real migrations directory is clean (zero unpinned SECURITY DEFINER creates)', () => {
    const migrations = readMigrations();
    const alterPinned = new Set<string>();
    for (const { sql } of migrations) {
      for (const m of sql.matchAll(
        /ALTER\s+FUNCTION\s+(?:public\.)?(\w+)\s*\([^)]*\)\s+SET\s+search_path/gi,
      )) {
        alterPinned.add(m[1]);
      }
    }
    const offenders: Unpinned[] = [];
    for (const { file, sql } of migrations) {
      for (const name of findUnpinnedSecdef(sql, alterPinned)) {
        offenders.push({ file, name: name.name });
      }
    }
    expect(offenders).toEqual([]);
  });
});
