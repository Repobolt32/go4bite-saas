#!/usr/bin/env bash
# RETIRED (2026-12-13, S4 close-out). This script started a throwaway
# Supabase stack for CI. The standing owner policy (docs/agents/
# current-work.md, "S4 database policy") forbids Docker, `supabase start`,
# and separate/throwaway Supabase anywhere in the agent path: the proof gate
# is scripts/ci/verify.sh (test:db embedded replay) and the live two-tenant
# suite is a manual operator step against the env-configured DB.
#
# It is kept only as a guard so accidental use fails loudly instead of
# silently provisioning a forbidden throwaway DB. The supervisor's
# bootstrap classification stays available for historical runs; no current
# run invokes it.

set -euo pipefail

if [ "${ALLOW_THROWAWAY_DB:-}" != "1" ]; then
  echo "::error::scripts/ci/bootstrap.sh is retired (S4 policy: no Docker, no supabase start, no throwaway DB)." >&2
  echo "Use: bash scripts/ci/verify.sh for the agent gate; run the live suite manually against the env-configured DB at slice handoff." >&2
  exit 1
fi
# ALLOW_THROWAWAY_DB=1 falls through to the historical throwaway bootstrap
# below — one-off manual replay only, never the agent chain.

ROOT="${GITHUB_WORKSPACE:-$(pwd)}"
TMP="${RUNNER_TEMP:-/tmp}"
RESULT_FILE="${TMP}/bootstrap-result.json"
START_TIME=$(date +%s)
RESULT_WRITTEN=0
CLASS="bootstrap-unknown"

write_result() {
  local status="$1" class="$2" message="$3"
  local duration_ms=$(( ( $(date +%s) - START_TIME ) * 1000 ))
  local escaped
  escaped=$(printf '%s' "$message" | jq -Rs .)
  printf '{"status":"%s","class":"%s","message":%s,"duration_ms":%s}\n' \
    "$status" "$class" "$escaped" "$duration_ms" > "$RESULT_FILE"
  RESULT_WRITTEN=1
}

fail() {
  local class="$1" message="$2"
  CLASS="$class"
  write_result "failed" "$class" "$message"
  echo "::error::bootstrap failed (${class}): ${message}"
  exit 1
}

on_exit() {
  local rc=$?
  if [ "$rc" -ne 0 ] && [ "$RESULT_WRITTEN" -eq 0 ]; then
    write_result "failed" "${CLASS}" "bootstrap exited ${rc} at line ${BASH_LINENO[0]:-?}"
  fi
}
trap on_exit EXIT

# Never print values from `supabase status -o env`; they are keys.
redact_status() {
  printf '%s\n' "$1" | sed -E 's/=.*/=<redacted>/'
}

if ! docker info >/dev/null 2>&1; then
  fail "bootstrap-start" "Docker daemon is not available"
fi

SUPABASE_CI_DIR="${TMP}/supabase-ci"
rm -rf "$SUPABASE_CI_DIR"
mkdir -p "$SUPABASE_CI_DIR/supabase/migrations"
cp "${ROOT}/supabase/config.toml" "$SUPABASE_CI_DIR/supabase/config.toml"
# The disposable workdir must not let the CLI apply the repo's migrations or seed.
sed -i '/^\[db\.migrations\]/,/^\[/ s/^enabled = true/enabled = false/' \
  "$SUPABASE_CI_DIR/supabase/config.toml"
sed -i '/^\[db\.seed\]/,/^\[/ s/^enabled = true/enabled = false/' \
  "$SUPABASE_CI_DIR/supabase/config.toml"

echo "Starting Supabase from ${SUPABASE_CI_DIR}"
if ! (cd "$SUPABASE_CI_DIR" && timeout 300 npx --yes supabase@latest start); then
  fail "bootstrap-start" "supabase start failed or timed out after 300s"
fi

# `supabase start` can return before every service is ready. Poll the status
# output instead of assuming the first response contains the API URL and keys.
STATUS_ENV=""
READY=0
for _ in $(seq 1 60); do
  STATUS_ENV=$(cd "$SUPABASE_CI_DIR" && npx --yes supabase@latest status -o env 2>/dev/null || true)
  has_api=$(printf '%s\n' "$STATUS_ENV" | grep -c '^API_URL=' || true)
  has_anon=$(printf '%s\n' "$STATUS_ENV" | grep -cE '^(ANON_KEY|PUBLISHABLE_KEY)=' || true)
  has_service=$(printf '%s\n' "$STATUS_ENV" | grep -cE '^(SERVICE_ROLE_KEY|SECRET_KEY)=' || true)
  if [ "${has_api:-0}" -gt 0 ] && [ "${has_anon:-0}" -gt 0 ] && [ "${has_service:-0}" -gt 0 ]; then
    READY=1
    break
  fi
  sleep 2
done
if [ "$READY" -ne 1 ]; then
  fail "bootstrap-start" "Supabase API did not become ready; status keys seen: $(redact_status "$STATUS_ENV" | tr '\n' ' ' | head -c 500)"
fi

DB_CONTAINER=$(docker ps --filter 'name=supabase_db_' --format '{{.Names}}' | sed -n '1p')
if [ -z "$DB_CONTAINER" ]; then
  fail "bootstrap-start" "Supabase database container not found"
fi

shopt -s nullglob
MIGRATIONS=("${ROOT}"/supabase/migrations/*.sql)
if [ "${#MIGRATIONS[@]}" -eq 0 ]; then
  fail "bootstrap-migration" "No migrations found in ${ROOT}/supabase/migrations"
fi
for migration in "${MIGRATIONS[@]}"; do
  echo "Applying $(basename "$migration")"
  if ! docker exec -i "$DB_CONTAINER" psql -U postgres -d postgres \
      -v ON_ERROR_STOP=1 < "$migration"; then
    fail "bootstrap-migration" "Failed applying $(basename "$migration")"
  fi
done

if ! docker exec -i "$DB_CONTAINER" psql -U postgres -d postgres \
    -c "NOTIFY pgrst, 'reload schema';"; then
  fail "bootstrap-migration" "PostgREST schema-cache reload failed"
fi

get_env() {
  printf '%s\n' "$STATUS_ENV" \
    | sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}$/\1/p"
}
API_URL=$(get_env API_URL)
ANON_KEY=$(get_env ANON_KEY)
SERVICE_ROLE_KEY=$(get_env SERVICE_ROLE_KEY)
[ -n "$ANON_KEY" ] || ANON_KEY=$(get_env PUBLISHABLE_KEY)
[ -n "$SERVICE_ROLE_KEY" ] || SERVICE_ROLE_KEY=$(get_env SECRET_KEY)
if [ -z "$API_URL" ] || [ -z "$ANON_KEY" ] || [ -z "$SERVICE_ROLE_KEY" ]; then
  fail "bootstrap-start" "Could not parse the local Supabase status output; keys seen: $(redact_status "$STATUS_ENV" | tr '\n' ' ' | head -c 500)"
fi

# Mask before writing to GITHUB_ENV so a later `set -x` or echo cannot leak them.
printf '::add-mask::%s\n' "$ANON_KEY" "$SERVICE_ROLE_KEY"
{
  echo "NEXT_PUBLIC_SUPABASE_URL=${API_URL}"
  echo "NEXT_PUBLIC_SUPABASE_ANON_KEY=${ANON_KEY}"
  echo "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=${ANON_KEY}"
  echo "SUPABASE_SECRET_KEY=${SERVICE_ROLE_KEY}"
  echo "SUPABASE_SERVICE_ROLE_KEY=${SERVICE_ROLE_KEY}"
} >> "${GITHUB_ENV:?GITHUB_ENV is required}"

write_result "ok" "" "Throwaway Supabase ready at ${API_URL}"
echo "Throwaway Supabase ready at ${API_URL}"
