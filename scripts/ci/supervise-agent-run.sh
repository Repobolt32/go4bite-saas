#!/usr/bin/env bash
# Supervise failed Claude Agent runs.
#
# Triggered by workflow_run (failure/timed_out) and by a schedule sweep. It
# classifies the failure from the failed job log, then either re-dispatches the
# agent with a bounded attempt budget or escalates to a human. It never edits
# code, migrations, workflows, or approval-gated files.
set -euo pipefail

: "${REPO:?REPO is required}"
: "${GH_TOKEN:?GH_TOKEN is required}"
RUN_ID="${RUN_ID:-}"
MAX_ATTEMPTS="${MAX_ATTEMPTS:-2}"
WORKFLOW_FILE="claude-agent.yml"
MARKER="agent-supervisor"

log() { printf '%s\n' "$*" >&2; }

issue_comments() {
  local issue_number="$1"
  gh api "repos/${REPO}/issues/${issue_number}/comments?per_page=100" --paginate
}

supervised_run_ids() {
  local issue_number="$1"
  issue_comments "$issue_number" |
    jq -r --arg marker "$MARKER" \
      '.[] | select(.body | contains($marker)) | .body' |
    sed -n 's/.*agent-supervisor run=\([0-9][0-9]*\).*/\1/p'
}

attempt_count() {
  local issue_number="$1"
  issue_comments "$issue_number" |
    jq -r --arg marker "$MARKER" \
      '.[] | select(.body | contains($marker)) | .body' |
    grep -c 'attempt=' || true
}

classify() {
  local log_file="$1" bootstrap_class="${2:-}"
  # A structured bootstrap result beats log regexes. Map the script's classes
  # onto the supervisor's retry policy before falling back to the log.
  case "$bootstrap_class" in
    bootstrap-start | bootstrap-timeout) printf 'bootstrap\n'; return ;;
    bootstrap-migration) printf 'bootstrap-migration\n'; return ;;
    bootstrap-auth) printf 'auth\n'; return ;;
    bootstrap-*) printf 'bootstrap-unknown\n'; return ;;
  esac
  # The post-agent PR gate writes a precise marker; it beats generic regexes
  # because it knows which required check failed.
  if grep -q 'AGENT_PR_GATE_FAILED' "$log_file"; then
    printf 'ci-red\n'
    return
  elif grep -q 'AGENT_PR_GATE_TIMEOUT' "$log_file"; then
    printf 'ci-timeout\n'
    return
  elif grep -q 'AGENT_PR_GATE_NO_CHECKS' "$log_file"; then
    printf 'no-checks\n'
    return
  elif grep -qE 'AGENT_PR_GATE_NO_PR|AGENT_PR_GATE_CLOSED' "$log_file"; then
    printf 'no-pr\n'
    return
  elif grep -q 'AGENT_PR_GATE_UNMERGED' "$log_file"; then
    printf 'unmerged\n'
    return
  elif grep -q 'AGENT_PR_GATE_ERROR' "$log_file"; then
    printf 'gate-error\n'
    return
  fi
  if grep -qE 'schema_migrations_pkey|duplicate key value violates unique constraint' "$log_file"; then
    printf 'migration-ledger\n'
  elif grep -qiE 'Could not parse the local Supabase status output|Supabase API did not become ready|Supabase database container not found|supabase start failed' "$log_file"; then
    printf 'bootstrap\n'
  elif grep -qiE 'Bad credentials|authentication failed|token expired|Resource not accessible by integration' "$log_file"; then
    printf 'auth\n'
  elif grep -qiE 'no checks reported|Required status check|statusCheckRollup' "$log_file"; then
    printf 'missing-checks\n'
  elif grep -qiE 'permission_denials|permission denied|not allowed' "$log_file"; then
    printf 'permission-denied\n'
  elif grep -qiE 'merge conflict|not mergeable|CONFLICT \(content\)' "$log_file"; then
    printf 'merge-conflict\n'
  elif grep -qiE 'timed out|timeout|cancelled' "$log_file"; then
    printf 'stuck\n'
  else
    printf 'unknown\n'
  fi
}

# The agent workflow uploads bootstrap-result.json even when the bootstrap step
# fails. Prefer that structured class over the failed log.
read_bootstrap_class() {
  local run_id="$1" tmp class
  tmp=$(mktemp -d)
  if gh run download "$run_id" --repo "$REPO" --pattern 'bootstrap-result-*' --dir "$tmp" >/dev/null 2>&1; then
    class=$(find "$tmp" -name 'bootstrap-result.json' \
      -exec jq -r '.class // empty' {} \; -quit 2>/dev/null || true)
    printf '%s\n' "$class"
  fi
  rm -rf "$tmp"
}

comment() {
  local issue_number="$1" body="$2"
  gh issue comment "$issue_number" --repo "$REPO" --body "$body" >/dev/null
}

escalate() {
  local issue_number="$1" run_id="$2" class="$3" attempt="$4"
  # Move the ticket out of the agent queue first. If the comment then fails,
  # the issue is still safely parked for a human instead of staying eligible.
  gh issue edit "$issue_number" --repo "$REPO" --add-label ready-for-human >/dev/null
  gh issue edit "$issue_number" --repo "$REPO" --remove-label ready-for-agent >/dev/null || true
  comment "$issue_number" "$(cat <<EOF
<!-- ${MARKER} run=${run_id} attempt=${attempt} -->
## Agent supervisor: escalated (${class})

Run [${run_id}](https://github.com/${REPO}/actions/runs/${run_id}) failed and the supervisor could not repair it within ${MAX_ATTEMPTS} attempts.

A human needs to look at the run log. The ticket has been moved to \`ready-for-human\`.
EOF
)"
}

redispatch() {
  local issue_number="$1" run_id="$2" class="$3" attempt="$4" detail="${5:-}"
  local detail_block=""
  if [ -n "$detail" ]; then
    detail_block=$(printf '\nFailing required checks:\n%s\n\n' "$detail")
  fi
  # Dispatch first: if the comment fails, the retry has already started and the
  # next failure will be supervised. The reverse order could record an attempt
  # that never ran and then skip the retry.
  gh workflow run "$WORKFLOW_FILE" --repo "$REPO" -f issue="$issue_number"
  comment "$issue_number" "$(cat <<EOF
<!-- ${MARKER} run=${run_id} attempt=${attempt} -->
## Agent supervisor: re-dispatching (${class})

Run [${run_id}](https://github.com/${REPO}/actions/runs/${run_id}) did not finish with a green, merged PR. The supervisor is re-running issue #${issue_number} with the failure context. This is attempt ${attempt} of ${MAX_ATTEMPTS}.
${detail_block}
Run ID: \`${run_id}\`. Inspect it with \`gh run view ${run_id} --log-failed\` before changing code.
EOF
)"
}

supervise_run() {
  local run_id="$1"
  local run_json conclusion display_title issue_number state attempts existing
  local log_file class bootstrap_class cancelled_jobs claude_conclusion detail

  run_json=$(gh api "repos/${REPO}/actions/runs/${run_id}")
  conclusion=$(printf '%s' "$run_json" | jq -r '.conclusion // ""')
  display_title=$(printf '%s' "$run_json" | jq -r '.display_title // ""')

  case "$conclusion" in
    failure | timed_out) ;;
    cancelled)
      # A run can be cancelled at the run level because a failed `claude` job
      # left the approve-parked watcher running. Only supervise that shape;
      # a human cancelling a healthy run has no failed job to repair.
      cancelled_jobs=$(gh api "repos/${REPO}/actions/runs/${run_id}/jobs?per_page=100")
      claude_conclusion=$(printf '%s' "$cancelled_jobs" | jq -r '[.jobs[] | select(.name == "claude")] | first | .conclusion // ""')
      case "$claude_conclusion" in
        failure | timed_out) ;;
        *)
          log "Run ${run_id}: cancelled but claude job conclusion '${claude_conclusion}'; skipping."
          return 0
          ;;
      esac
      ;;
    *)
      log "Run ${run_id}: conclusion '${conclusion}' is not failure/timed_out/cancelled; skipping."
      return 0
      ;;
  esac

  issue_number=$(printf '%s' "$display_title" | sed -n 's/.*#\([0-9][0-9]*\).*/\1/p' | head -1)
  if [ -z "$issue_number" ]; then
    log "Run ${run_id}: no issue number in display title '${display_title}'; skipping."
    return 0
  fi

  state=$(gh api "repos/${REPO}/issues/${issue_number}" --jq '.state' 2>/dev/null || true)
  if [ "$state" != "open" ]; then
    log "Run ${run_id}: issue #${issue_number} is not open; skipping."
    return 0
  fi

  if gh api "repos/${REPO}/pulls/${issue_number}" >/dev/null 2>&1; then
    log "Run ${run_id}: #${issue_number} is a pull request; supervisor only handles issue runs."
    return 0
  fi

  existing=$(supervised_run_ids "$issue_number" | grep -Fx "$run_id" || true)
  if [ -n "$existing" ]; then
    log "Run ${run_id}: already supervised; skipping."
    return 0
  fi

  attempts=$(attempt_count "$issue_number")
  attempts=$((attempts + 1))
  if [ "$attempts" -gt "$MAX_ATTEMPTS" ]; then
    log "Run ${run_id}: issue #${issue_number} used ${MAX_ATTEMPTS} attempts; escalating."
    escalate "$issue_number" "$run_id" "attempt-limit" "$attempts"
    return 0
  fi

  log_file=$(mktemp)
  # `--log-failed` can fail for expired or still-running logs; classify what we have.
  gh run view "$run_id" --repo "$REPO" --log-failed >"$log_file" 2>/dev/null || true
  bootstrap_class=$(read_bootstrap_class "$run_id")
  class=$(classify "$log_file" "$bootstrap_class")
  log "Run ${run_id}: issue #${issue_number}, class=${class}, attempt=${attempts}/${MAX_ATTEMPTS}."

  case "$class" in
    bootstrap | ci-red | ci-timeout | gate-error | no-checks | no-pr | unmerged | migration-ledger | merge-conflict | stuck)
      detail=""
      if [ "$class" = "ci-red" ]; then
        detail=$(grep -a 'AGENT_PR_GATE_CHECK ' "$log_file" | sed 's/^.*AGENT_PR_GATE_CHECK /- /' | head -10 || true)
      fi
      redispatch "$issue_number" "$run_id" "$class" "$attempts" "$detail"
      ;;
    *)
      escalate "$issue_number" "$run_id" "$class" "$attempts"
      ;;
  esac
}

# A failed `claude` job does not stop `approve-parked`: the watcher keeps
# running for up to its timeout and holds the `claude-<issue>` concurrency
# group, so a queued retry never starts. Cancel that stale run, then re-dispatch
# only when no other run for the issue is already queued or running.
sweep_stale_runs() {
  local cutoff="$1"
  gh run list --repo "$REPO" --workflow "$WORKFLOW_FILE" --status in_progress --limit 50 \
    --json databaseId,createdAt,displayTitle \
    --jq ".[] | select(.createdAt < \"${cutoff}\") | [.databaseId, .displayTitle] | @tsv" |
  while IFS=$'\t' read -r run_id display_title; do
    [ -n "$run_id" ] || continue
    local jobs_json claude_conclusion running issue_number labels state other attempts
    jobs_json=$(gh api "repos/${REPO}/actions/runs/${run_id}/jobs?per_page=100")
    claude_conclusion=$(printf '%s' "$jobs_json" | jq -r '[.jobs[] | select(.name == "claude")] | first | .conclusion // ""')
    running=$(printf '%s' "$jobs_json" | jq -r '[.jobs[] | select(.status == "in_progress")] | length')
    if [ "$claude_conclusion" != "failure" ] && [ "$claude_conclusion" != "cancelled" ] && [ "$claude_conclusion" != "timed_out" ]; then
      continue
    fi
    if [ "$running" -eq 0 ]; then
      continue
    fi

    log "Run ${run_id}: claude job is ${claude_conclusion} but ${running} job(s) still running; cancelling to release the concurrency lock."
    gh run cancel "$run_id" --repo "$REPO" >/dev/null || true

    issue_number=$(printf '%s' "$display_title" | sed -n 's/.*#\([0-9][0-9]*\).*/\1/p' | head -1)
    [ -n "$issue_number" ] || continue

    state=$(gh api "repos/${REPO}/issues/${issue_number}" --jq '.state' 2>/dev/null || true)
    [ "$state" = "open" ] || continue
    labels=$(gh api "repos/${REPO}/issues/${issue_number}" --jq '[.labels[].name] | join(",")' 2>/dev/null || true)
    case ",${labels}," in
      *,ready-for-agent,*) ;;
      *)
        log "Run ${run_id}: issue #${issue_number} is not ready-for-agent; not re-dispatching."
        continue
        ;;
    esac

    # Cancellation is asynchronous; exclude this run by ID while checking for
    # an already-queued retry, so we never dispatch a duplicate.
    other=$(gh run list --repo "$REPO" --workflow "$WORKFLOW_FILE" --limit 50 \
      --json databaseId,displayTitle,status \
      --jq ".[] | select(.databaseId != ${run_id}) | select(.status == \"queued\" or .status == \"in_progress\") | select(.displayTitle | test(\"#${issue_number}([^0-9]|$)\")) | .databaseId" |
      head -1)
    if [ -n "$other" ]; then
      log "Run ${run_id}: issue #${issue_number} already has run ${other} queued/running; not re-dispatching."
      continue
    fi

    attempts=$(attempt_count "$issue_number")
    attempts=$((attempts + 1))
    if [ "$attempts" -gt "$MAX_ATTEMPTS" ]; then
      escalate "$issue_number" "$run_id" "stale-approver" "$attempts"
      continue
    fi
    redispatch "$issue_number" "$run_id" "stale-approver" "$attempts"
  done
}

if [ -n "$RUN_ID" ]; then
  supervise_run "$RUN_ID"
  exit 0
fi

# Schedule sweep: release runs stuck behind the parked-approval watcher, then
# catch failures whose workflow_run event was missed. Only look at the last two
# hours so the sweep does not replay old failures.
sweep_stale_runs "$(date -u -d '15 minutes ago' +%Y-%m-%dT%H:%M:%SZ)"
since=$(date -u -d '2 hours ago' +%Y-%m-%dT%H:%M:%SZ)
gh run list --repo "$REPO" --workflow "$WORKFLOW_FILE" --limit 50 \
  --json databaseId,conclusion,createdAt \
  --jq ".[] | select(.conclusion == \"failure\" or .conclusion == \"timed_out\" or .conclusion == \"cancelled\") | select(.createdAt >= \"${since}\") | .databaseId" |
while IFS= read -r run_id; do
  [ -n "$run_id" ] || continue
  supervise_run "$run_id"
done
