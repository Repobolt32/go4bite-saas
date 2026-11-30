#!/usr/bin/env bash
# Applies exclusions.list: tracked-at-base paths are restored to origin/master;
# paths absent at base (added by source A) are removed. Leaves real conflicts.
set -euo pipefail

manifest=".github/import/exclusions.list"
[ -f "$manifest" ] || { echo "::error::missing $manifest"; exit 1; }

restored=0
removed=0

while IFS= read -r pattern; do
  # Trim leading and trailing whitespace.
  pattern="${pattern#"${pattern%%[![:space:]]*}"}"
  pattern="${pattern%"${pattern##*[![:space:]]}"}"
  [ -z "$pattern" ] && continue

  while IFS= read -r -d '' path; do
    if git cat-file -e "HEAD:${path}" 2>/dev/null; then
      git restore --source=HEAD --staged --worktree -- "$path"
      restored=$((restored + 1))
    else
      git rm -f --ignore-unmatch -- "$path" >/dev/null
      removed=$((removed + 1))
    fi
  done < <(
    # Union of paths in the staged merge and paths already in B's HEAD:
    # a clean delete/modify resolution removes the index entry, so the index
    # alone would miss files that must be restored.
    {
      git ls-files -z -- "$pattern"
      git ls-tree -r -z --name-only HEAD -- "$pattern"
    } | sort -z -u
  )
done < <(grep -v '^[[:space:]]*#' "$manifest" | grep -v '^[[:space:]]*$')

echo "::notice::exclusions applied: restored=$restored removed=$removed"

if git diff --name-only --diff-filter=U | grep -q .; then
  echo "::notice::remaining conflicts for the agent:"
  git diff --name-only --diff-filter=U | tee "${RUNNER_TEMP:-/tmp}/merge-conflicts.txt"
else
  : > "${RUNNER_TEMP:-/tmp}/merge-conflicts.txt"
  echo "::notice::no conflicts remain after exclusions"
fi
