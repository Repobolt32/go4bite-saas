#!/usr/bin/env bash
# Pushes the run branch with the PAT (so ci.yml triggers) and creates/updates a
# draft PR. Never merges.
set -euo pipefail

fail() { echo "::error::$*"; exit 1; }

: "${IMPORT_PAT:?IMPORT_PAT is required}"
: "${BRANCH:?BRANCH is required}"
: "${PHASE:?PHASE is required}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"

case "$PHASE" in
  wave1) title="chore(import): wave 1 — common source (through v0.2.0)" ;;
  wave2) title="chore(import): wave 2 — security and integration batch" ;;
  *) fail "phase must be wave1 or wave2" ;;
esac

git config user.name "go4bite-import-bot"
git config user.email "import-bot@users.noreply.github.com"

remote="https://x-access-token:${IMPORT_PAT}@github.com/${GITHUB_REPOSITORY}.git"
git push "$remote" "HEAD:refs/heads/${BRANCH}"

body_file="${RUNNER_TEMP:-/tmp}/source-import-pr-body.md"
sed -e "s/{{PHASE}}/${PHASE}/g" -e "s/{{BRANCH}}/${BRANCH}/g" \
  .github/import/pr-body.md > "$body_file"

existing=$(gh pr list --repo "$GITHUB_REPOSITORY" --head "$BRANCH" --state open \
  --json number --jq '.[0].number // empty')

if [ -n "$existing" ]; then
  gh pr edit "$existing" --repo "$GITHUB_REPOSITORY" --title "$title" --body-file "$body_file"
  echo "::notice::updated draft PR #$existing"
else
  gh pr create --repo "$GITHUB_REPOSITORY" --base master --head "$BRANCH" \
    --draft --title "$title" --body-file "$body_file"
fi
