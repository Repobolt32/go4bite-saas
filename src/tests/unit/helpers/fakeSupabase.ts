/**
 * Small in-memory PostgREST-style query fake for reader unit tests.
 * Supports the builder subset used by the owner order readers: select, filters
 * (eq/is/in/gte/lt/gt/or), order, range, limit and awaiting the builder.
 */
export type FakeRow = Record<string, unknown>;

export interface FakeOp {
  op: string;
  args: unknown[];
}

export interface FakeQueryCall {
  table: string;
  ops: FakeOp[];
}

export interface FakeQueryResult {
  data: FakeRow[] | null;
  error: { message: string } | null;
}

interface OrderSpec {
  column: string;
  ascending: boolean;
  nullsFirst?: boolean;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function valuesEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'string' && UUID_RE.test(a) && UUID_RE.test(b)) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a) < String(b) ? -1 : 1;
}

function matchesOrClause(row: FakeRow, clause: string): boolean {
  const patterns = clause.split(',').map((part) => part.trim());
  return patterns.some((pattern) => {
    const match = /^([a-zA-Z0-9_]+)\.ilike\.%([^%]*)%$/.exec(pattern);
    if (!match) return false;
    const value = String(row[match[1]] ?? '').toLowerCase();
    return value.includes(match[2].toLowerCase());
  });
}

function applyOp(row: FakeRow, { op, args }: FakeOp): boolean {
  if (op === 'eq') {
    const [col, val] = args as [string, unknown];
    return valuesEqual(row[col], val);
  }
  if (op === 'is') {
    const [col, val] = args as [string, unknown];
    return val === null ? row[col] == null : valuesEqual(row[col], val);
  }
  if (op === 'in') {
    const [col, vals] = args as [string, unknown[]];
    return vals.some((val) => valuesEqual(row[col], val));
  }
  if (op === 'gte') {
    const [col, val] = args as [string, unknown];
    if (row[col] == null) return false;
    return compareValues(row[col], val) >= 0;
  }
  if (op === 'gt') {
    const [col, val] = args as [string, unknown];
    if (row[col] == null) return false;
    return compareValues(row[col], val) > 0;
  }
  if (op === 'lt') {
    const [col, val] = args as [string, unknown];
    if (row[col] == null) return false;
    return compareValues(row[col], val) < 0;
  }
  if (op === 'or') {
    return matchesOrClause(row, String(args[0]));
  }
  return true;
}

export interface FakeSupabase {
  tables: Record<string, FakeRow[]>;
  errors: Record<string, { message: string } | undefined>;
  failWhen?: (call: FakeQueryCall) => boolean;
  calls: FakeQueryCall[];
  from: (table: string) => FakeQueryBuilder;
  reset: () => void;
}

export class FakeQueryBuilder implements PromiseLike<FakeQueryResult> {
  private readonly ops: FakeOp[] = [];
  private readonly call: FakeQueryCall;

  constructor(
    private readonly db: FakeSupabase,
    private readonly table: string,
  ) {
    this.call = { table, ops: this.ops };
    db.calls.push(this.call);
  }

  select(...args: unknown[]): this {
    this.ops.push({ op: 'select', args });
    return this;
  }

  eq(...args: unknown[]): this {
    this.ops.push({ op: 'eq', args });
    return this;
  }

  is(...args: unknown[]): this {
    this.ops.push({ op: 'is', args });
    return this;
  }

  in(...args: unknown[]): this {
    this.ops.push({ op: 'in', args });
    return this;
  }

  gte(...args: unknown[]): this {
    this.ops.push({ op: 'gte', args });
    return this;
  }

  gt(...args: unknown[]): this {
    this.ops.push({ op: 'gt', args });
    return this;
  }

  lt(...args: unknown[]): this {
    this.ops.push({ op: 'lt', args });
    return this;
  }

  or(...args: unknown[]): this {
    this.ops.push({ op: 'or', args });
    return this;
  }

  order(column: string, options?: { ascending?: boolean; nullsFirst?: boolean }): this {
    this.ops.push({
      op: 'order',
      args: [column, options ?? {}],
    });
    return this;
  }

  range(from: number, to: number): this {
    this.ops.push({ op: 'range', args: [from, to] });
    return this;
  }

  limit(count: number): this {
    this.ops.push({ op: 'limit', args: [count] });
    return this;
  }

  private execute(): FakeQueryResult {
    const error = this.db.errors[this.table];
    if (error && (!this.db.failWhen || this.db.failWhen(this.call))) {
      return { data: null, error };
    }
    const source = this.db.tables[this.table] ?? [];
    let rows = source.filter((row) =>
      this.ops.every((op) => ['select', 'order', 'range', 'limit'].includes(op.op) || applyOp(row, op)),
    );

    const orders = this.ops
      .filter((op) => op.op === 'order')
      .map((op) => {
        const [column, options] = op.args as [string, { ascending?: boolean; nullsFirst?: boolean }];
        return {
          column,
          ascending: options?.ascending !== false,
          nullsFirst: options?.nullsFirst,
        } satisfies OrderSpec;
      });
    if (orders.length > 0) {
      rows = [...rows].sort((a, b) => {
        for (const spec of orders) {
          const av = a[spec.column] ?? null;
          const bv = b[spec.column] ?? null;
          if (av === null && bv === null) continue;
          if (av === null) return spec.nullsFirst ? -1 : 1;
          if (bv === null) return spec.nullsFirst ? 1 : -1;
          const cmp = compareValues(av, bv);
          if (cmp !== 0) return spec.ascending ? cmp : -cmp;
        }
        return 0;
      });
    }

    const rangeOp = this.ops.find((op) => op.op === 'range');
    if (rangeOp) {
      const [from, to] = rangeOp.args as [number, number];
      rows = rows.slice(from, to + 1);
    }
    const limitOp = this.ops.find((op) => op.op === 'limit');
    if (limitOp) {
      rows = rows.slice(0, Number(limitOp.args[0]));
    }
    return { data: rows, error: null };
  }

  then<TResult1 = FakeQueryResult, TResult2 = never>(
    onfulfilled?: ((value: FakeQueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return Promise.resolve(this.execute()).then(onfulfilled ?? undefined, onrejected ?? undefined);
  }
}

export function createFakeSupabase(
  tables: Record<string, FakeRow[]> = {},
): FakeSupabase {
  const db: FakeSupabase = {
    tables,
    errors: {},
    calls: [],
    from: (table: string) => new FakeQueryBuilder(db, table),
    reset: () => {
      db.calls.length = 0;
      db.errors = {};
      db.failWhen = undefined;
    },
  };
  return db;
}
