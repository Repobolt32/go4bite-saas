#!/usr/bin/env bash
# Post-agent invariants. Fails closed if the import touched tenant core, the
# exclusion manifest results, the import workflow itself, or the wrong
# migration names; or if the staged merge is not what it claims to be.
set -euo pipefail

fail() { echo "::error::$*"; exit 1; }

: "${PHASE:?PHASE is required}"
base="origin/master"
manifest=".github/import/exclusions.list"

case "$PHASE" in
  wave1) target=1f8bf31 ;;
  wave2) target=85e9e30 ;;
  *) fail "phase must be wave1 or wave2" ;;
esac

# 1. No unmerged paths.
if git ls-files -u | grep -q .; then
  git ls-files -u
  fail "unmerged paths remain"
fi

# 2. The staged merge is real, reachable, and has the intended second parent.
merge_sha=$(git log --merges --format=%H -1)
[ -n "$merge_sha" ] || fail "no merge commit found"
git merge-base --is-ancestor "$merge_sha" HEAD || fail "merge commit $merge_sha is not an ancestor of HEAD"
second_parent=$(git rev-parse "${merge_sha}^2")
[ "$second_parent" = "$(git rev-parse "$target")" ] \
  || fail "merge second parent is $second_parent, expected $target"
echo "merge commit: $merge_sha (second parent $second_parent)"

# 3. Tenant core is byte-identical to origin/master.
TENANT_CORE=(
  src/proxy.ts
  src/app/page.tsx
  src/lib/tenant.ts
  src/lib/tenantDb.ts
  src/lib/tenantSlug.ts
  scripts/check-tenant-scoping.mjs
  supabase/migrations/20261111000000_tenant_registry.sql
  supabase/migrations/20261111000001_restaurant_settings_v2.sql
  supabase/migrations/20261111000002_catalog_tenancy.sql
  src/tests/integration/tenancy
  src/tests/unit/lib/proxy-tenant.test.ts
  src/tests/unit/lib/tenant.test.ts
  src/tests/unit/lib/tenantDb.test.ts
  src/tests/unit/lib/middleware.test.ts
  src/tests/e2e/e2eMenuSeed.ts
  src/tests/e2e/global-setup.ts
)
for p in "${TENANT_CORE[@]}"; do
  if git rev-parse --verify --quiet "${base}:${p}" >/dev/null; then
    git diff --quiet "$base" -- "$p" || fail "tenant-core path changed: $p"
  else
    [ -z "$(git ls-files -- "$p")" ] || fail "tenant-core path was added: $p"
  fi
done

# 4. Every excluded path matches origin/master (restored) or is absent (removed).
while IFS= read -r pattern; do
  pattern="${pattern#"${pattern%%[![:space:]]*}"}"
  pattern="${pattern%"${pattern##*[![:space:]]}"}"
  [ -z "$pattern" ] && continue
  if ! git diff --quiet "$base" -- "$pattern"; then
    git diff --name-only "$base" -- "$pattern"
    fail "excluded path differs from baseline: $pattern"
  fi
done < <(grep -v '^[[:space:]]*#' "$manifest" | grep -v '^[[:space:]]*$')

# 5. The import agent must not edit its own workflow.
git diff --quiet "$base" -- .github/workflows/source-import.yml \
  || fail ".github/workflows/source-import.yml was modified during the import"

# 6. Migration renumbering landed and old names are gone.
if [ "$PHASE" = "wave1" ]; then
  for f in \
    20261101000001_webhook_event_status_lifecycle.sql \
    20261111000003_return_penalty_evidence.sql \
    20261111000004_order_pickup_codes.sql \
    20261111000005_rider_entered_pickup_otp.sql \
    20261111000006_restaurant_settings_cancellation_fee.sql; do
    [ -f "supabase/migrations/$f" ] || fail "missing wave-1 migration $f"
  done
  for old in \
    20261026200000_return_penalty_evidence.sql \
    20261101000002_order_pickup_codes.sql \
    20261106000000_rider_entered_pickup_otp.sql \
    20261111000000_restaurant_settings_cancellation_fee.sql; do
    [ ! -f "supabase/migrations/$old" ] || fail "old migration name still present: $old"
  done
else
  [ -f supabase/migrations/20261101000001_webhook_event_status_lifecycle.sql ] \
    || fail "wave-1 webhook lifecycle migration is missing from the base"
  [ ! -f supabase/migrations/20261121000000_webhook_event_status_lifecycle.sql ] \
    || fail "webhook lifecycle migration must not be renamed in wave 2"
  for f in \
    20261122000000_raise_auto_reject_default.sql \
    20261122000001_webhook_event_processed_note.sql \
    20261122000002_create_order_items_snapshot_guard.sql \
    20261127000001_delivery_handover_proof.sql \
    20261127000002_auth_hardening.sql \
    20261127000003_whatsapp_outbox.sql; do
    [ -f "supabase/migrations/$f" ] || fail "missing wave-2 migration $f"
  done
fi

# 7. No replace refs may be pushed (they are local-only by default; this is a tripwire).
refs=$(git for-each-ref --format='%(refname)' refs/replace || true)
[ -z "$refs" ] || { echo "$refs"; fail "replace refs still present"; }

# 8. The workflow commits everything before publishing.
if [ -n "$(git status --porcelain)" ]; then
  git status --short
  fail "working tree is dirty before publish"
fi

# 9. No agent scratch artifacts are tracked.
if git ls-files | grep -Eq 'claude-output|merge-conflicts|remaining-conflicts'; then
  git ls-files | grep -E 'claude-output|merge-conflicts|remaining-conflicts'
  fail "agent scratch artifacts are tracked"
fi

echo "::notice::guard OK for phase=$PHASE"
