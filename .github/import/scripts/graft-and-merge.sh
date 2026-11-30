#!/usr/bin/env bash
# Creates the run branch, applies the Wave-1 graft, and stages the merge.
# The replace ref is deleted immediately after the merge state is created: it is
# never pushed and is not needed once MERGE_HEAD and the index are staged.
set -euo pipefail

fail() { echo "::error::$*"; exit 1; }

: "${PHASE:?PHASE is required}"
: "${BRANCH:?BRANCH is required}"

case "$PHASE" in
  wave1) target=1f8bf31; expected_base=8cf7d80 ;;
  wave2) target=85e9e30; expected_base=1f8bf31 ;;
  *) fail "phase must be wave1 or wave2" ;;
esac

git config user.name "go4bite-import-bot"
git config user.email "import-bot@users.noreply.github.com"

git checkout -B "$BRANCH" origin/master

if [ "$PHASE" = "wave1" ]; then
  git replace --graft 5342114 8cf7d80
fi

base=$(git merge-base "$BRANCH" "$target")
[ "$base" = "$(git rev-parse "$expected_base")" ] \
  || fail "merge-base($BRANCH,$target)=$base, expected $expected_base"

git merge --no-commit --no-ff "$target" || true
[ -f .git/MERGE_HEAD ] || fail "git merge did not create a merge state (already merged?)"

if [ "$PHASE" = "wave1" ]; then
  git replace -d 5342114 >/dev/null 2>&1 || true
fi

echo "replace refs still present (never pushed):"
git for-each-ref --format='  %(refname)' refs/replace || true

if git diff --name-only --diff-filter=U | grep -q .; then
  echo "::notice::remaining conflicts after exclusions:"
  git diff --name-only --diff-filter=U
else
  echo "::warning::merge produced no conflicts; exclusions and the agent still run"
fi
