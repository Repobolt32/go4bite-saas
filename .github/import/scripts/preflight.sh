#!/usr/bin/env bash
# Fails closed before any source import step runs. Read-only: makes no commits,
# branches, tags, or pushes.
set -euo pipefail

fail() { echo "::error::$*"; exit 1; }
warn() { echo "::warning::$*"; }
note() { echo "::notice::$*"; }

: "${PHASE:?PHASE is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"

case "$PHASE" in
  preflight|wave1|wave2) ;;
  *) fail "unknown phase '$PHASE' (expected preflight, wave1, or wave2)" ;;
esac

missing=0
for f in \
  .github/import/exclusions.list \
  .github/import/pr-body.md \
  .github/import/scripts/graft-and-merge.sh \
  .github/import/scripts/apply-exclusions.sh \
  .github/import/scripts/guard.sh \
  .github/import/scripts/publish.sh \
  .scratch/multi-tenant-saas/import/phase-1-preflight.md \
  .scratch/multi-tenant-saas/import/phase-2-wave1.md \
  .scratch/multi-tenant-saas/import/phase-3-wave2.md; do
  if [ ! -f "$f" ]; then
    echo "::error::missing required file: $f"
    missing=1
  fi
done
[ "$missing" -eq 0 ] || exit 1

[ "$(git rev-parse --is-shallow-repository)" = "false" ] \
  || fail "shallow checkout: the workflow must use actions/checkout with fetch-depth: 0"

for pin in 5342114 8cf7d80 1f8bf31 85e9e30 d310373; do
  git cat-file -e "${pin}^{commit}" 2>/dev/null \
    || fail "missing commit $pin (did the source fetch step run?)"
done

git merge-base --is-ancestor 5342114 HEAD \
  || fail "HEAD does not contain the fork root 5342114"

if [ -z "${CLAUDE_API_KEY:-}" ] && [ -z "${CLAUDE_OAUTH:-}" ]; then
  fail "no agent credential: set ANTHROPIC_API_KEY (OpenCode gateway token) or CLAUDE_CODE_OAUTH_TOKEN"
fi
[ -n "${IMPORT_PAT:-}" ] || fail "IMPORT_PAT is not set"

if [ "$PHASE" != "preflight" ] && [ "${IMPORT_DB_ENABLED:-}" != "true" ]; then
  fail "wave phases require IMPORT_DB_ENABLED=true (typegen runs before the gates)"
fi
if [ "${IMPORT_DB_ENABLED:-}" = "true" ]; then
  [ -n "${IMPORT_DB_URL:-}" ] || fail "IMPORT_DB_ENABLED=true but IMPORT_DB_URL is empty"
  db_mode="${IMPORT_DB_MODE:-types-only}"
  case "$db_mode" in
    full|types-only) ;;
    *) fail "unknown IMPORT_DB_MODE '$db_mode' (expected full or types-only)" ;;
  esac
  if [ "$db_mode" = "full" ]; then
    [ -n "${NEXT_PUBLIC_SUPABASE_URL:-}" ] || fail "NEXT_PUBLIC_SUPABASE_URL is required to run the integration suite"
    [ -n "${SUPABASE_SECRET_KEY:-}" ] || fail "SUPABASE_SECRET_KEY is required to run the integration suite"
  else
    note "IMPORT_DB_MODE=$db_mode: database is read-only (typegen only)"
  fi
fi

# The pre-SaaS docs must already be retired on master; otherwise the import
# would resurrect or fight them.
legacy=$(git ls-files -- \
  .agents AGENTS.md GEMINI.md GOAL.md todo.md batch_todo.md \
  docs/plans docs/specs docs/superpowers 2>/dev/null | head -n 1 || true)
if [ -n "$legacy" ]; then
  if [ "${IMPORT_ALLOW_LEGACY_DOCS:-}" = "1" ]; then
    warn "legacy pre-SaaS docs are still tracked (found $legacy); continuing because IMPORT_ALLOW_LEGACY_DOCS=1"
  else
    fail "docs reset is not on master (found $legacy); commit it or set IMPORT_ALLOW_LEGACY_DOCS=1"
  fi
fi

git config user.name "go4bite-import-bot"
git config user.email "import-bot@users.noreply.github.com"

if [ "$PHASE" = "wave2" ]; then
  base=$(git merge-base HEAD 85e9e30)
  expected=$(git rev-parse 1f8bf31)
  [ "$base" = "$expected" ] \
    || fail "Wave 1 is not merged: merge-base(HEAD,85e9e30)=$base, expected $expected"
else
  # Prove the graft connects the histories without leaving a replace ref behind.
  git replace --graft 5342114 8cf7d80 >/dev/null
  base=$(git merge-base HEAD 1f8bf31)
  git replace -d 5342114 >/dev/null 2>&1 || true
  expected=$(git rev-parse 8cf7d80)
  [ "$base" = "$expected" ] \
    || fail "graft check failed: merge-base(HEAD,1f8bf31)=$base, expected $expected"
fi

if [ -n "${GH_TOKEN:-}" ]; then
  if ! latest=$(gh run list --repo "$GITHUB_REPOSITORY" --workflow ci.yml --branch master \
      --limit 1 --json status,conclusion --jq '.[0] // empty' 2>/dev/null); then
    fail "could not query ci.yml runs; check the PAT's Actions: read scope"
  fi
  if [ -z "$latest" ]; then
    warn "no ci.yml run found on master; establish a green baseline before wave 1"
  else
    status=$(printf '%s' "$latest" | jq -r '.status // "unknown"')
    conclusion=$(printf '%s' "$latest" | jq -r '.conclusion // "null"')
    if [ "$status" != "completed" ] || [ "$conclusion" != "success" ]; then
      fail "latest ci.yml on master is not green (status=$status conclusion=$conclusion)"
    fi
  fi
fi

if tag_sha=$(git rev-parse -q --verify refs/tags/pre-import-2026-11-30); then
  tag_commit=$(git rev-parse "${tag_sha}^{commit}")
  [ "$tag_commit" = "$(git rev-parse d310373)" ] \
    || fail "rollback tag pre-import-2026-11-30 points at $tag_commit, expected d310373"
else
  warn "pre-import-2026-11-30 tag is not present; d310373 is the rollback commit"
fi

note "preflight OK for phase=$PHASE"
