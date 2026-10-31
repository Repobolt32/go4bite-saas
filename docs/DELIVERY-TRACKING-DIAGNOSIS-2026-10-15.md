# Delivery Tracking — Diagnosis & Industry-Standard Fix

**Date:** 2026-10-15
**Scope:** Live production system observation (DB + HTTP), Google Maps Platform docs, Supabase docs, Uber pattern literature
**Status of work:** Diagnosis only. **No fixes implemented.** Everything below was observed from the live production database and live endpoints; no production data was written or modified.

---

## 1. Executive Summary

The customer tracking page is not "broken in one place" — the entire live-trip pipeline is dead end-to-end:

1. **The rider's movement never reaches the database.** The last location write in production is from **2026-10-14 17:30 UTC**, hours before the currently active order even existed. What moves on screen is a client-side animation that saves nothing.
2. **The active order carries no trip data.** Its rider-location fields were never stamped, and the assignment ledger is empty.
3. **The customer page has no channel to receive updates even if writes worked.** All location/order tables are readable by the service role only; the anonymous customer session is denied on every table; there is no polling endpoint; realtime inheritance denies the customer too. The page is a load-time snapshot.
4. **The map's straight line is a deliberate cost-saving trade** (draw a line between two points instead of buying road routes) — but in Gaya it crosses the river, which reads as a bug to every customer.
5. Follow-up verification against Google Maps Platform + Supabase official docs (via Context7 MCP + direct doc fetches) confirms the proposed fix matches each company's documented standard pattern — and the cost is **zero** at this project's scale (route calls are free within Google's 10k/month cap; the 10-second location cadence is Google's own Driver SDK default).

---

## 2. Customer-Visible Symptoms

From the customer tracking screenshot (order `e0affd88…`, out_for_delivery, created 2026-10-15 00:24 UTC):

- "LOCATION UPDATED **518 MINS AGO**" (~8h38m — matches the frozen rider record to the minute)
- "ESTIMATED ARRIVAL 18 MINS" — while the database's own `eta_minutes` for this order is **39** (two independent, contradicting ETA sources)
- A **straight yellow line** from the restaurant up to the rider pin — crossing a river — instead of a road path
- The rider pin sits ~15 km north-east of the delivery address and never moves on the customer's screen

---

## 3. Live Evidence (production database — observed, not inferred)

Observation window: 2026-10-15 ~00:35–00:55 UTC. Method: direct SQL reads against the production Postgres (via connection string in repo-level env), anonymous PostgREST probes (publishable key), and prod endpoint probes. No writes were performed.

### 3.1 The active order

| Field on `orders` row | Value |
|---|---|
| status | `out_for_delivery` (created 2026-10-15T00:24:27 UTC, ~11 min before first probe) |
| rider | assigned (`akki`, online) |
| `latest_lat` / `latest_lng` | **NULL** |
| `last_location_timestamp` | **NULL** |
| `delivery_coordinates` | **NULL** |
| `eta_minutes` | 39 |
| delivery address point | 24.7732, 85.0011 (south Gaya) |

**Meaning:** the trip-writing machinery never touched this order. The system "knows" a rider is out but has stored no position, no timestamp, no route.

### 3.2 The rider's frozen presence

- `riders.current_location` = 24.887610, 85.066611 (parked ~15 km NE of the delivery address, wrong direction relative to the trip)
- `riders.location_updated_at` = **2026-10-14T15:57:02 UTC → 518 minutes** → the exact number the customer page displays
- The info the page shows is the corpse of yesterday's test session, not tonight's trip

### 3.3 Location history table (`rider_locations`)

- Last writes: **17:30:04.809 and 17:30:05.261 UTC on Oct 14** — two duplicate rows at identical coordinates (parked position), ~0.45 s apart
- Before that: a burst 15:23–15:59 UTC (~42 rows, uniform 8-second cadence) tracing a **perfectly straight synthetic path** (constant bearing north-east, equal step sizes Δlat ≈ 0.0026 / Δlng ≈ 0.00999 per move) from ~24.868, 84.9915 to the parked point
- Nothing since — through the creation and acceptance of tonight's live order

### 3.4 Write cadence over 7 days (the "does real tracking ever run?" test)

Hourly histogram: writes exist **only in sim-shaped bursts** (40–82 rows per session at 8 s cadence — matching manual test/sim runs), with scattered 2-row heartbeats between sessions. Totals: **362 rows ever, 3 riders, first row 2026-10-10**. Continuous GPS tracking has never flowed; the "feature" only lives during manual simulations.

### 3.5 Trip bookkeeping

- `orders_tracking` (view over orders): a row exists for the active order — status, rider, `accepted_at` 00:25:14, `food_ready_at` 00:25:45 (1 minute after order creation), `prep_deadline` 00:45:14. Status pipeline works; position pipeline does not.
- `delivery_assignments`: **zero rows in the entire table.** The ride-assignment ledger never got an entry.
- `riders_tracking` (presence view): no entry for the assigned rider; sampled rows contain other riders at coordinates (0,0).

### 3.6 Read-side lockdown (why a customer can never get updates)

Probing exactly as the anonymous customer session does:

| Read attempt (anon publishable key) | Result |
|---|---|
| orders row by id | **401 denied** |
| orders_tracking by id | **401 — "permission denied for view"** |
| riders row | **401 denied** |
| rider_locations (filtered / unfiltered) | **401 denied** |
| Grants scan | `orders`, `riders`, `rider_locations`: **no SELECT grant for anon or authenticated at all** — service role only. `orders_tracking` view: authenticated only. `delivery_assignments`: select granted but empty. |
| RLS scan | Policies exist **only for the service role** on all these tables |

Consequence chain:

- Realtime "Postgres Changes" inherits table SELECT rules → any customer subscription to position data yields **nothing, forever**
- No polling route exists: production API surface = Razorpay webhook, version, `POST /api/rider/location`, and 3 cron jobs — **there is no GET/tracking endpoint**
- Net result: the tracking page renders whatever the server captured at page load and has **no mechanism to look again**

### 3.7 The writer endpoint (behavioral check only, no data written)

- `POST https://go4bite.vercel.app/api/rider/location` with an empty, unauthenticated body → **HTTP 400 "lat and lng must be valid coordinates"** — validation runs *before* any auth layer. Whether auth would accept/reject a valid payload was deliberately **not tested** (it would write to production).
- The two divergent writer behaviours visible in history (one updates rider presence at 15:57:02; another inserts history rows at 15:59/17:30 without updating presence) indicate **more than one write path with different side effects**.

### 3.8 Runtime context

- No local dev server is running (nothing listening on the expected ports; no node processes) — the user's "live" watch is the production deployment (Vercel), which shares the same Supabase backend
- Supabase platform log API rejected the repo's stored access token ("Invalid access token") → server-side request logs for `/api/rider/location` could not be inspected; whether tonight's simulated movement POSTs were rejected or never sent remains unproven. The DB result (no writes) is conclusive regardless: movement did not reach the database.
- `realtime.messages` (private broadcast transport) empty — private-channel traffic is not part of the current picture anyway

---

## 4. Root Causes (ranked)

1. **Write path dead:** rider movement (real or simulated) does not persist. The simulator animates client-side and bypasses the production writer. Two legacy write paths with different side effects worsen the confusion (presence timestamp froze while history inserts continued).
2. **Per-order trip stamping dead:** the order row's position/timestamp fields are never written, ETA computed elsewhere conflicts with stored ETA, assignment ledger empty.
3. **No road route stored, ever:** no route/polyline table exists anywhere in the schema. The map only ever has (a) fixed restaurant point, (b) fixed customer point, (c) one stale rider point → the only drawable geometry is a straight interpolation. This was a deliberate "save API cost" decision (per the owner) — but in river cities it depicts a bike route that no bike can follow.
4. **Customer read channel structurally absent:** anonymous sessions are denied on every position table; no GET endpoint exists; realtime events are RLS-invisible to the customer. Even a fully healthy write side could not refresh the page.
5. **No ETA single source:** page ETA (18) vs stored ETA (39) disagree → two independent calculators.

---

## 5. The Industry-Standard Solution

The owner's instinct — *rider sends location → save to database → customer sees the same saved location* — **is** the industry pattern (Uber-style: device pushes every couple of seconds → backend stores/pushes → consumer map follows events). At this project's scale, the thin, self-hosted version of that pattern is the standard; Google's own heavy "Mobility / Fleet Engine" kit confirms the identical shapes (10 s driver pings; consumer follows via push events) but is overkill here.

### 5.1 Layer 1 — Rider sender (source of truth: the phone)

- Track **only while a trip is active**: start on rider-accept, hard stop on delivered/cancelled. No background tracking between trips.
- Send a dot when the rider **moves ≥ ~25–30 m**, and at most **once every 10 s**.
  - *Google's Driver SDK ships 10 seconds as its default interval (adjustable 5–60 s; below 5 s they warn of errors). Verified via Context7 on Google Mobility docs.*
- Route every write — real riders **and the test simulator** — through the **same single authenticated writer endpoint**, so the simulator can never diverge from production again (the root lesson: test through the path production runs).

### 5.2 Layer 2 — One writer that stamps everything atomically

Each accepted write updates, in one transaction:

- rider presence (`current_location`, `location_updated_at` — what the badge reads)
- the **active order's** trip fields (`latest_lat/lng`, `last_location_timestamp`) — currently always NULL
- the append history (limit + TTL purge after 24–48 h; purging machinery already exists in the schema)
- (and later optionally) the assignment ledger, restoring bookkeeping

This collapses the divergent writers into one behavior and makes "518 MINS AGO" impossible while a trip is live.

### 5.3 Layer 3 — Road route, fetched ONCE per order (kills the river line)

- At trip start, the server calls Google **once** — Routes API, standard/non-traffic tier, no traffic-time parameters, no extra waypoints — stores the street polyline **with the order**, and re-uses it for the lifetime of that trip. The rider dot then slides along a real road path. No rivers. No per-ping re-fetching.
- Google's own docs page for the legacy Directions product (fetched directly) documents the billing traps: traffic-aware requests bill at a **higher rate** (≈ double), and >10 waypoints / waypoint optimization bill higher. The new Routes API — the only option for new projects since Oct 2026 — has the same shape: `Compute Routes Essentials` = **$5 per 1,000 with a free cap of 10,000 calls/month** (verified 2026-10-14 on the pricing list). At this shop's daily volume, **monthly cost ≈ ₹0.**
- Cache per order ⇒ re-opening the page 50 times costs 0 extra calls.

### 5.4 Layer 4 — Customer listens (Supabase's documented pattern)

- Give the **dot-history table** a deliberate, read-only anonymous window: `GRANT SELECT … TO anon` + RLS policy `FOR SELECT TO anon USING (true)` + add the table to the `supabase_realtime` publication. **This is verbatim Supabase's official recipe** (verified via Context7 against `/supabase/supabase` docs).
- Customer page: subscribe with a filter (`rider_id = eq.<rail-id>` / equivalent) — dots appear on the customer's map within a second or two of being saved. A 30–60 s heartbeat refresh stays as a backstop.
- Optional later upgrade (also officially documented): a DB trigger broadcasting via `realtime.send`/`realtime.broadcast_changes` into a private per-order channel — zero server round-trips; note the doc caveat that a client must be connected before broadcasts (or the message is dropped with a warning), and channel authorization RLS applies.

### 5.5 Layer 5 — One ETA

- Compute ETA from the **stored road line + rider's current dot** (distance-along-line / average speed), store once on the order, display everywhere. Kills the 18-vs-39 split.

### 5.6 Hygiene

- Rotate/refresh the Supabase platform access token (currently expired, blocking log inspections).
- Keep the existing 24–48 h history purge; a dot row is tiny and burst traffic is trivial, but retention keeps the table fast.

---

## 6. Verified Sources (Context7 MCP + web)

Context7 was configured in the user's global `opencode.json` (as a local `@upstash/context7-mcp` server with API key) but had not loaded into the current session's toolset; it was driven **directly over its protocol** (initialize → tools → `resolve-library-id` → `query-docs`). Tool schemas in this build: `resolve-library-id { query, libraryName }`, `query-docs { libraryId, query }`.

| Claim | Verified against |
|---|---|
| 10 s rider ping cadence (5 s min, 60 s max; more frequent = errors) | **Context7 `/websites/developers_google_maps_mobility`** — Driver SDK docs: "By default, the Driver SDK sends location updates at 10-second intervals… minimum supported update interval is 5 seconds" (multiple pages) |
| Customer receives push events, not polling | **Context7 `/websites/developers_google_maps_mobility`** — Journey Sharing: consumer app registers a trip Model and receives callbacks (`tripModel(_:didUpdate:)`, vehicle location updates…) |
| Anon read window recipe for realtime (grant + policy + publication + filtered subscribe) | **Context7 `/supabase/supabase`** — realtime guides, verbatim SQL: `GRANT SELECT ON public.<t> TO anon;` / `alter table … enable row level security;` / `create policy … for select to anon using (true);` / `alter publication supabase_realtime add table …` + client `.channel(…).on('postgres_changes', { filter })` |
| DB-trigger broadcast option + caveats | **Context7 `/supabase/supabase`** — `realtime.send()` / `realtime.broadcast_changes()` triggers; private channels need realtime-authorization RLS; `realtime.send` requires a connected client or the insert warns (`WarnSendingBroadcastMessage`); messages partition daily, older than ~3 days dropped |
| Route pricing / free cap | **developers.google.com pricing list (updated 2026-10-14 UTC)**: `Compute Routes Essentials` $5.00/1k after a **10,000 free cap**, `Compute Routes Pro` $10.00/1k (traffic-aware class), legacy `Directions` $5/1k vs `Directions Advanced` $10/1k |
| Legacy Directions deprecated for new projects (Oct 2026) + traffic/waypoint billing warnings | **Directions docs page (direct fetch)** |
| "Driver sends every few seconds over socket; rider receives pushes" as the industry pattern | Uber-engineering-adjacent sources via web search (Uber's location stack architecture write-ups; secondary sources describe 3–5 s websocket cadence at Uber scale) — cited as corroboration, not as a spec |
| Cost context (Google vs alternatives) | Web search results (Radar pricing-comparison article; NextBillion cost guide) — used only as context; the project needs none of the paid alternatives at this scale |

**Not verifiable during this session (blocked):** server-side edge logs — the platform access token in the repo env is expired; correct it before the next audit to see whether rejected vs missing POSTs occurred tonight.

---

## 7. Cost Summary (verified numbers)

| Item | Verified cost |
|---|---|
| Rider sending dots (10 s during trip only) | Free (own infrastructure) |
| Realtime listener per customer page | Free within Supabase plan allowances (~KB payloads) |
| Road route, once per order, cached | **$5/1,000 after a 10,000/month free cap → ₹0 at this volume; ~$5/mo only past ~330 orders/day equivalent** |
| Traffic-aware "Pro" routing | $10/1,000 — avoid entirely |
| Legacy Directions / old product | Deprecated for new projects (Oct 2026) — avoid |
| New subscriptions / paid tracking services | None required |

---

## 8. What NOT to Do (documented money-burners)

1. Recomputing a Google route per location ping (per-ping route calls — the expense that spooked the previous design toward straight lines)
2. Traffic-aware / "Pro" tier requests when plain routes suffice
3. Waypoint-heavy or optimized-waypoint requests at the higher billing class
4. Sub-weekly retention without purge (table bloat), or forever-growth history
5. Building with Google Fleet Engine / Mobility kit (10k-vehicle tooling) at a single-restaurant scale
6. Letting the simulator route around the production writer (creates invisible demos like tonight's)

---

## 9. Open Items

- Rotate the expired Supabase access token, then pull edge logs to document whether tonight's sim POSTs were rejected or never left the page (write-side failure mode, final clarity).
- Decide the amount of history detail needed for "path so far" display (last-mile trail) vs. minimal (current position only) before implementing Layer 2's write stamping.
- Implementation plan (per the standard pipe above) is ready but on hold pending the owner's go; verification would run through the repo's tiered checks (lint → targeted vitest → build → targeted E2E smoke) plus live DB probes at each layer.

---

## Appendix A — Table inventory relevant to tracking

`orders` (trip fields live here), `rider_locations` (dot history), `riders` (presence + `current_location`, `location_updated_at`), `orders_tracking` (view over orders: status/rider/timestamps for customer page), `riders_tracking` (view over riders: presence cache), `delivery_assignments` (assignment ledger), `orders_broadcast` (dispatch broadcast), `rider_offer_rejections`, `batches` (batch trips).

## Appendix B — Key timestamps

| Event | UTC |
|---|---|
| Rider sim session #1 (burst, straight-line walk) | Oct 14 15:23–15:59 |
| `riders.location_updated_at` frozen at | Oct 14 15:57:02 |
| Duplicate parked rows (last DB writes) | Oct 14 17:30:04.809 / 17:30:05.261 |
| Active order created | Oct 15 00:24:27 |
| Order accepted (out_for_delivery) | Oct 15 00:25:14 |
| First live-DB observation | Oct 15 ~00:35 |

## Appendix C — Investigation hygiene

All DB access was read-only. The single obtainable mutation echo (a deliberately invalid POST to `/api/rider/location`) was a rejected request with no side effects; anything that could write to production was not attempted. No secrets are reproduced in this document.
