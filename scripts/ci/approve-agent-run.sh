#!/usr/bin/env bash
# Approve an `action_required` run only when it belongs to the agent's PR.
#
# The old check used the git commit author name, which a human can spoof. The
# GitHub API commit author is not a reliable identity either: when the App token
# expires, the push falls back to GITHUB_TOKEN and the API author becomes
# github-actions[bot], while the git name stays claude[bot] (verified on PR #97,
# commit 2898948f). The stable signal is the PR author: a human cannot make a
# pull request authored by a bot account.
set -euo pipefail

: "${REPO:?REPO is required}"
: "${GH_TOKEN:?GH_TOKEN is required}"
RUN_ID="${1:?run id is required}"
HEAD_SHA="${2:?head sha is required}"

PR_META=$(gh api "repos/${REPO}/commits/${HEAD_SHA}/pulls" \
  --jq '[.[] | select(.state == "open")][0] // empty | "\(.user.login)\t\(.user.type)\t\(.number)"' 2>/dev/null || true)
if [ -z "$PR_META" ]; then
  echo "No pull request associated with ${HEAD_SHA}; skipping."
  exit 0
fi

IFS=$'\t' read -r PR_AUTHOR PR_TYPE PR_NUMBER <<< "$PR_META"
case "$PR_AUTHOR" in
  claude\[bot\]|app/claude|github-actions\[bot\]) ;;
  *)
    echo "PR author '${PR_AUTHOR}' is not an allowed agent identity; skipping."
    exit 0
    ;;
esac
if [ "$PR_TYPE" != "Bot" ]; then
  echo "PR author '${PR_AUTHOR}' is type '${PR_TYPE}', not a bot; skipping."
  exit 0
fi

COMMIT_NAME=$(gh api "repos/${REPO}/commits/${HEAD_SHA}" --jq '.commit.author.name // ""')
if [ "$COMMIT_NAME" != "claude[bot]" ]; then
  echo "Commit author name '${COMMIT_NAME}' is not claude[bot]; skipping."
  exit 0
fi

echo "Approving run ${RUN_ID} for PR #${PR_NUMBER} (author ${PR_AUTHOR}, bot; commit author ${COMMIT_NAME})"
gh api --method POST "repos/${REPO}/actions/runs/${RUN_ID}/approve"
