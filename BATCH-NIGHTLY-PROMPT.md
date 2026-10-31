# /goal Session Prompt — Owner-Side Batching Fix (B1–B5)

Paste into a goal session as:

```text
/goal <OBJECTIVE below> --success "<SUCCESS CRITERIA below>" --constraints "<CONSTRAINTS below>" --max-turns 60
```

Do NOT activate here. This file is the plan source of truth for that session.

## WORKFLOW — TDD (mandatory)

Red-green-refactor on every code task, no exceptions:

1. RED — write the failing test first, run it, confirm it fails for the right
   reason (not an import typo). Paste the failure line as evidence.
2. GREEN — write the minimal implementation that makes it pass. No extra
   features, no refactoring fellow travelers.
3. REFACTOR — only after green, and re-run the suite after.
4. COMMIT — one commit per green step (see tasks.md checkboxes).

Forbidden: implementation before a failing test exists; editing tests to match
implementation instead of the spec; skipping the red-run "because it's obvious".
If a test can't be written first (e.g. SQL migration), the throwaway verify
script in `C:\Users\iamku\AppData\Local\Temp\opencode\` is the red step — write
the assertions before deploying.

## OBJECTIVE

Implement the owner-side batching fix v2: post-hoc merge of same-rider solo pairs
(B4) with pay disclosure, lost-batch alert shipped together with merge, `##`
display fix (B3), stale spec strike (B1/B2), and `join_batch_held_pair` RPC with
server-computed geometry guards (B5). Owner-click batching stays the single
batching path; rider `acceptOrder` stays solo-only FCFS, untouched.

## PHASES (in order)

### Phase 1 — B3 display fix (no approval needed)
1. Grep ALL `#`-prefix render sites: rider `TerminalView.tsx:267,290` (known),
   owner `OrderCard.tsx:71` (already correct — verify), HistoryView,
   DeliveryConfirmationModal, admin pages.
2. One `formatFriendlyId` helper: strip leading `#`s, render once; fallback
   `#<id.slice(0,8)>` only when `friendly_id` null; never assume `GR-` format.
3. Tests: helper unit tests (`#GR-`, `GR-`, `null`) + component assertion that
   `##` never renders. Fixtures must use production-format `#`-prefixed IDs.

### Phase 2+3 (combined ship) — alert + post-hoc merge
Shipped together so no stale "combine unavailable" UX ever exists. Banner copy:
"Both stops already with {rider} — tap Merge to combine into 1 trip, saves ₹Z."

**2a. Engine (`src/lib/batch.ts`)**
- `isHeldPairBatchable({orderA, orderB, resto})`: same rider, both
  `preparing|ready`, both `batch_id IS NULL`, coords present, near-store bypass
  (≤0.3 km), angular diff ≤ 90°. NO rider object, NO proximity check.
- `findLostBatchPairs(heldSolos, resto)`: group held solos by `rider_id`,
  pairwise check, return `{ riderId, orderAId, orderBId, lostSaving }`.
- G1 BOUNDARY (comment in code): proximity/location skip applies ONLY to held
  pairs. Normal `isBatchable` (unassigned B) keeps the 1.0 km rider check.

**2b. Migration (`supabase/migrations/2026XXXXXX_join_batch_held_pair.sql`)**
- New `join_batch_held_pair(...)` — do NOT alter `join_batch`.
- TRUE SECOND GATE: RPC takes NO geometry params. It computes
  haversine/bearing/angular-diff in SQL from stored lat/lng (resolve coords
  source via `getRestoCoordinates` at implementation time). Enforces: angular
  diff ≤ 90° (unless near-store bypass) + `trip_km ≤ 1.4 × longest solo leg`
  (legs from stored `distance_km`).
- Guarded UPDATEs, `NOT FOUND → RAISE EXCEPTION`, `SECURITY DEFINER`,
  `search_path = public`.
- CAP ASSERTION: both orders inside rider's counted active set AND no third
  active order exists (`activeCount = 2`), not vacuous `≤ 2`.
- Identical `batches` audit-row insert. `REVOKE ALL ... FROM anon, authenticated`.
- Patch `src/types/database.types.ts` Functions map (strict `rpc()` typecheck).

**2c. Server (`src/app/actions/ownerActions.ts`)**
- `getLostBatchAlerts()`: read-only `{ success, data?, error? }`, polled on the
  existing 5 s cycle.
- `combineHeldPair(orderAId, orderBId)`: mirrors `combineAndDispatch` —
  `verifyAdminSession`, UUID + `A !== B`, fetch via `BATCH_ORDER_COLS`, assert
  same non-null `rider_id`, assert rider `is_active` (online ignored per G1),
  server-side `isHeldPairBatchable`, `suggestStops` → `getGoogleMapsTripRouteData`
  (API failure BLOCKS), `ownerSaving = soloA + soloB − tripEarning` with
  **`ownerSaving <= 0 → BLOCK`** (never cut rider pay for zero owner benefit),
  shared `priceTrip` helper extracted for both functions (DRY), call new RPC,
  map RAISE → `{ success:false, error }` (covers owner-owner race + startRiding
  race), `revalidatePath('/admin/orders') + ('/admin/reports')`.

**2d. UI**
- `OwnerDashboardClient`: SEPARATE `lostBatchAlerts` state map keyed
  `orderAId → orderBId` + separate prop. Never overload `recommendations`.
- `OrderCard`: merge banner with pay disclosure — `Solo ₹X+₹Y → Trip ₹T` +
  direction reason + "window closes when rider taps Start Riding". Dismissible.
  Success reuses `showCombined` + existing joint-dispatch branch.
- `TerminalView`: grouped card gains "Combined by restaurant · 1 trip total ₹T"
  + per-stop breakdown. No changes to `startRiding` / `deliver_order`.
- Edge cases: either OFD → block; route API fail → block; missing lat/lng →
  block; different riders → block (use normal combine).

### Phase 4 — B5 verification (inside 2b, no separate phase)
Integration tests (`src/tests/integration/`, skip-if-no-DB): direct service-role
RPC calls with 95° geometry and 2.0× detour MUST raise. Vitest mocks cover
app-layer only.

### Phase 5 — B1/B2 spec strike (consent already given in-chat)
- `sec-fixes-plan.md`: strike `Batch Order Assignments` bullets (:55-60) →
  `SUPERSEDED by batch_todo.md v2: owner-decided via combineAndDispatch; rider
  acceptOrder is solo-only FCFS, never writes batch_id (§15 E-1). Cite
  riderActions.ts:162-174, ownerActions.ts:458+, 20260911000000_join_batch.sql.`
  Rewrite verify step 3 (:126): two sequential rider accepts must NOT share
  `batch_id`; owner-card combine → shared `batch_id`, split earnings.
- `unresolved-issues.md:21` → resolved; point to `TerminalView.tsx:69-73,306`.

### Phase 6 — Close-out
- `npm run build`, `npm run test` (unit + integration), `npm run lint`.
- Live replay (TEST- prefix + cleanup runbook): 2 same-direction solos → one
  rider → alert + merge banner → confirm pay disclosure → joint dispatch →
  grouped card → deliver both → settlement = 1 step, dead miles once.
  Opposite-direction pair → blocked. Delete TEST rows, revert rider stats,
  verify zero leftovers.
- Changelog note: post-hoc merge is an additive exception for same-rider
  pre-dispatch pairs; v2 owner-decided batching stays canonical.

## SUCCESS CRITERIA (for --success)

"All phases 1–6 implemented on a dedicated branch; `npm run build`, `npm run
test`, and `npm run lint` pass with zero errors; business-logic verification
passes: (1) engine unit tests cover eligible pair, opposite-direction reject,
OFD reject, different-rider reject, null-location pass, saving math;
(2) action tests cover happy path, every guard, ownerSaving<=0 block, RPC
throw mapping; (3) integration tests prove the RPC itself raises on 95°
geometry and 2.0× detour via direct service-role calls; (4) component tests
prove no `##` renders and merge banner shows Solo→Trip pay disclosure;
(5) live replay proves end-to-end merge → joint dispatch → single-settlement
delivery plus opposite-direction block, with TEST data fully cleaned up and
rider stats reverted. Done = proof, not claims."

## CONSTRAINTS (for --constraints)

"Plan-only source is this file. Do not touch `src/lib/razorpay.ts` or auth
code. TypeScript strict, no `any`. Actions return `{ success, data?, error? }`
with try/catch. Migration additive-only; never modify existing migrations or
`join_batch`. `.planning/` edits limited to the two struck sections (approved
exception to read-only). No file deletions without explicit consent. Rider
accept path (`acceptOrder`) behavior unchanged — solo-only FCFS. Do not claim
done without passing build + tests + lint AND the business-logic proofs above."
use context7 mcp when needed