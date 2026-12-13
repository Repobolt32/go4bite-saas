#!/usr/bin/env bash
# The repo proof gate for the agent. Mirrors the `quality` CI job, with an
# optional narrowed vitest step.
#
# Usage:
#   bash scripts/ci/verify.sh
#   bash scripts/ci/verify.sh src/tests/unit/foo.test.ts
#
# The optional arguments are passed to `npm run test --`; every other gate runs
# in full. The script fails on the first failing command.
set -euo pipefail

ROOT="${GITHUB_WORKSPACE:-$(pwd)}"
cd "$ROOT"

if [ ! -d node_modules ]; then
  echo "node_modules missing; running npm ci --ignore-scripts"
  npm ci --ignore-scripts
fi
if [ "$(uname -s)" = "Linux" ]; then
  npm rebuild @embedded-postgres/linux-x64
fi

echo "== migration version prefixes =="
node scripts/check-migration-versions.mjs

echo "== lint =="
npm run lint

echo "== typecheck =="
npm run typecheck

echo "== static tenant gates =="
npm run verify:static

echo "== unit tests =="
if [ "$#" -gt 0 ]; then
  npm run test -- "$@"
else
  npm run test
fi

echo "== db tests =="
npm run test:db

echo "== build =="
npm run build

echo "== build secret scan =="
npm run verify:build-secrets
