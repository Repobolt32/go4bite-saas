#!/usr/bin/env node
/**
 * CI preflight for the live integration / Playwright E2E suites.
 * Usage: node scripts/check-test-env.mjs <integration|e2e>
 * Reads only the current process environment (CI provides it); no dependencies.
 */
import { findTestEnvProblems } from './test-env-contract.mjs';

const kind = process.argv[2];
if (kind !== 'integration' && kind !== 'e2e') {
  console.error('Usage: node scripts/check-test-env.mjs <integration|e2e>');
  process.exit(2);
}

const problems = findTestEnvProblems(kind, process.env);
if (problems.length > 0) {
  for (const problem of problems) {
    console.log(`::error::${problem}`);
  }
  console.error(`[test-env] ${kind} preflight failed with ${problems.length} problem(s).`);
  process.exit(1);
}

console.log(`[test-env] ${kind} environment contract OK`);
