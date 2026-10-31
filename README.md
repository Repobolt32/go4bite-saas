# Resto â€” Restaurant Ordering Template

Clone-per-restaurant ordering stack: customer menu/checkout, owner dashboard,
rider app (Capacitor) + desktop wrapper (Electron), Razorpay payments,
Supabase backend. One clone = one restaurant = one Supabase project + one deploy.

## New clone in 5 steps

1. Copy this repo; fill `.env` from `.env.example` (`NEXT_PUBLIC_RESTO_ID`,
   `NEXT_PUBLIC_RESTO_NAME`, Supabase keys, Razorpay keys, `ADMIN_PASSWORD`).
2. `npx supabase link --project-ref <CLONE-PROJECT-REF>` then
   `npx supabase db push` (baseline + all deltas apply cleanly on a fresh project).
3. Run `docs/clone-config.sql` in the clone's SQL editor (coordinates, license
   row, delivery toggle). License row `restaurant_id` must equal `NEXT_PUBLIC_RESTO_ID`.
4. `docs/DEPLOY-CHECKLIST.md` â€” per-clone renames (Android `app_name`,
   Electron builder identity). Never commit per-restaurant values.
5. `npm run build && npm run test`, then deploy.

## Commands

| Command | Purpose |
|---------|---------|
| `npm run dev` | Start dev server |
| `npm run build` | Production build |
| `npm run test` | Unit tests (Vitest) |
| `npx playwright test` | E2E tests |
| `npm run lint` | ESLint + type checking |

## Template rules (enforced)

- No restaurant-specific values in code, migrations, or tests â€” everything
  per-clone flows through env (`NEXT_PUBLIC_RESTO_*`) or `docs/clone-config.sql`.
- Migrations must stay restaurant-neutral (no baked coordinates, names, URLs).
- `TEMPLATE-DRIFT` tests fail the suite if brand strings leak back in.
- `.planning/` is read-only history of the original build; do not edit.

## Rollout notes

- **Rider Android App ID (`com.resto.rider`):** The Rider Android package ID is standardized to lowercase `com.resto.rider`. Any devices with legacy installs (e.g. `com.restoloop.rider` or mixed-case `com.Resto.rider`) require a complete uninstall of the old app before installing the new APK update.

