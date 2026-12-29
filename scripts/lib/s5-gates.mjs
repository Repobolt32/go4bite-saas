import { collectApplicationSources } from './s4-gates.mjs';

/**
 * S5-01 static-gate rules for fail-closed admin/owner tenant reads.
 *
 * All tenant reads must receive a concrete tenant id and filter by it
 * unconditionally. A nullable `tenantId` or a conditional tenant filter
 * silently widens a query to every restaurant when resolution fails.
 *
 * Like the S4 gates, the finders are pure over `{ path, text }` entries so
 * each rule can be exercised against a fixture tree.
 */

export const S5_TENANT_READ_FILES = [
  'src/app/actions/reportActions.ts',
  'src/app/actions/adminActions.ts',
  'src/app/actions/ownerActions.ts',
  'src/lib/adminReadRoute.ts',
  'src/app/admin/orders/page.tsx',
  'src/lib/adminLayoutRead.ts',
  'src/lib/ownerAdvisoriesRead.ts',
  'src/lib/ownerOrdersRead.ts',
  'src/lib/ownerOrderDetailsRead.ts',
  'src/lib/ownerDashboardRead.ts',
];

const NULLABLE_TENANT =
  /\btenantId\s*(?:\?\s*:\s*string|:\s*string\s*\|\s*(?:null|undefined))/;

/**
 * A capability check (`if (tenantId)`, `if (!tenantId)`, `tenantId && ...`)
 * means a missing tenant skips the filter instead of failing closed.
 */
const TENANT_GUARD =
  /\bif\s*\(\s*!?\s*tenantId\b|\btenantId\s*&&|\btenantId\s*(?:===|!==)\s*(?:null|undefined)\b/;

/** The old apex fallback: resolve a path tenant or degrade to an unscoped null. */
const PATH_TENANT_NULL_FALLBACK =
  /\.kind\s*===\s*['"]path['"]\s*\?[^;{}]*?:\s*null\b/;

/** Tenant filter applied only when a tenant happens to be present, or with a fallback. */
const CONDITIONAL_TENANT_FILTER =
  /\btenantId\s*\?[^;{}]*?\.eq\(\s*['"]restaurant_id['"]|\.eq\(\s*['"]restaurant_id['"]\s*,[^)]*(?:\?\?|\|\|)\s*(?:['"]{2}|null)\b/;

/**
 * Read helpers and actions that directly query a tenant table must keep an
 * unconditional `.eq('restaurant_id', ...)` filter on every tenant read.
 */
const REQUIRED_TENANT_FILTERS = {
  'src/app/actions/reportActions.ts': {
    pattern: /\.eq\(\s*['"]restaurant_id['"]\s*,\s*tenantId\s*\)/g,
    min: 2,
  },
  'src/app/actions/adminActions.ts': {
    pattern: /\.eq\(\s*['"]restaurant_id['"]\s*,\s*scope\.tenantId\s*\)/g,
    min: 1,
  },
  'src/app/admin/orders/page.tsx': {
    pattern: /\.eq\(\s*['"]restaurant_id['"]\s*,\s*tenantId\s*\)/g,
    min: 1,
  },
  'src/lib/adminLayoutRead.ts': {
    pattern: /\.eq\(\s*['"]restaurant_id['"]\s*,\s*tenantId\s*\)/g,
    min: 3,
  },
  'src/lib/ownerAdvisoriesRead.ts': {
    pattern: /\.eq\(\s*['"]restaurant_id['"]\s*,\s*tenantId\s*\)/g,
    min: 5,
  },
  'src/lib/ownerOrdersRead.ts': {
    pattern: /\.eq\(\s*['"]restaurant_id['"]\s*,\s*tenantId\s*\)/g,
    min: 1,
  },
  'src/lib/ownerOrderDetailsRead.ts': {
    pattern: /\.eq\(\s*['"]restaurant_id['"]\s*,\s*tenantId\s*\)/g,
    min: 2,
  },
};

function lineOf(text, pattern) {
  const lines = text.split('\n');
  const index = lines.findIndex((line) => pattern.test(line));
  return index === -1 ? null : index + 1;
}

/**
 * Pure finder for the S5-01 tenant-helper rules. Returns `path:line (reason)`
 * strings for every violation, or `[]` when the supplied sources are clean.
 */
export function findS5TenantHelperViolations(entries) {
  const offenders = [];
  const targets = new Set(S5_TENANT_READ_FILES);

  for (const entry of entries) {
    if (!targets.has(entry.path)) continue;

    const nullableLine = lineOf(entry.text, NULLABLE_TENANT);
    if (nullableLine !== null) {
      offenders.push(`${entry.path}:${nullableLine} (nullable tenantId)`);
    }

    const guardLine = lineOf(entry.text, TENANT_GUARD);
    if (guardLine !== null) {
      offenders.push(`${entry.path}:${guardLine} (conditional tenant guard)`);
    }

    const fallbackLine = lineOf(entry.text, PATH_TENANT_NULL_FALLBACK);
    if (fallbackLine !== null) {
      offenders.push(`${entry.path}:${fallbackLine} (path tenant may fall back to null)`);
    }

    const conditionalLine = lineOf(entry.text, CONDITIONAL_TENANT_FILTER);
    if (conditionalLine !== null) {
      offenders.push(`${entry.path}:${conditionalLine} (conditional restaurant_id filter)`);
    }

    const required = REQUIRED_TENANT_FILTERS[entry.path];
    if (required) {
      const count = (entry.text.match(required.pattern) ?? []).length;
      if (count < required.min) {
        offenders.push(
          `${entry.path} (missing unconditional restaurant_id filter: ${count}/${required.min})`,
        );
      }
    }
  }

  return offenders;
}

export function runS5TenantHelperGate(root) {
  return findS5TenantHelperViolations(collectApplicationSources(root));
}
