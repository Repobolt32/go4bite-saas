# v2-ui.md — Rider UI v2 Reference (NOT SCHEDULED)

> **Status: planning / reference only. Do NOT implement yet.**
> Decision (2026-10-13): held back to avoid landing a broad cosmetic diff on top of in-flight rider work. Revisit as a standalone change.

**Full plan:** [`docs/superpowers/plans/2026-10-13-rider-bento-material-redesign.md`](docs/superpowers/plans/2026-10-13-rider-bento-material-redesign.md)

---

## What this is

Rider UI v2 = a **Bento Box grid** dashboard built on **Material Design principled action elements**, sitting on a **semantic color-token** foundation.

## Scope (5 phases)

1. **Token foundation** — add `z-green-dark` + `z-amber` to `globals.css`; add a Material/Bento CSS utility layer. (On `#1C1C1C`, Material "elevation" is expressed as *surface tone steps*, not drop-shadows.)
2. **Hex → token sweep** — mechanical `-[#HEX]` → `-z-*` replace across 9 rider files (~250 occurrences).
3. **Primitives** — `BentoTile` + `MaterialButton` (48px touch targets, state-layer, focus ring), tested.
4. **Bento dashboard** — Earnings = hero tile, Orders/Distance = unit tiles, Bonus = wide; Material action buttons.
5. **Permissions** — battery-optimization only (optional; native; Play-policy caveat).

## Key decisions locked in

- **No light mode, no theme toggle.** Dark UI stays. Token refactor is foundation-only.
- **Overlay bubble (uengage-style) deferred** — duplicates the existing foreground-location notification.
- **Physical-activity permission skipped** (not needed; `FusedLocationProvider` doesn't use it).
- **"GPS permission" is not a real Android permission** — covered by location access (#1).

## Permission audit summary

| # | Item | Permission | Present? | Needed? |
|---|------|-----------|----------|---------|
| 1 | Location | `ACCESS_FINE_LOCATION` (+COARSE) | Yes | Yes |
| 2 | Location all the time | `ACCESS_BACKGROUND_LOCATION` | Yes | Yes |
| 3 | "GPS" | (none — not a real permission) | N/A | — |
| 4 | Display over other apps | `SYSTEM_ALERT_WINDOW` | No | Only if bubble is built (deferred) |
| 5 | Notifications | `POST_NOTIFICATIONS` | Yes | Yes |
| 6 | Physical activity | `ACTIVITY_RECOGNITION` | No | **No** |
| 7 | Battery optimization | `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` | No | Recommended (Play-policy caveat) |

## Impact on the rider app

**No functional/behavioral changes.** Purely visual + structural. Untouched: location tracking, online/offline logic, orders, auth/session, server actions, routing, caching.

- **Only new behavior:** the optional battery-optimization prompt (Phase 5) — skippable.
- **Real risk (not logic):** `TerminalView.tsx` markup restructure + a broad class-name diff. Mitigated by preserving all `data-testid`/labels and per-step tests.
- **Coordination risk:** landing this alongside in-flight rider changes (e.g. the rider-dashboard perf plan) → hold until the tree is calm.

## Verification (when implemented)

- Phase 1/3/4: `npm run lint` + targeted `npx vitest run`.
- Phase 4 end: `npm run lint && npm run test && npm run build`.
- Phase 5: manual on a physical Android device — **not CI-verifiable**.
