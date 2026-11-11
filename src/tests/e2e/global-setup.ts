import { createE2EClient, ensureE2EMenu, SEED_CATEGORIES, SEED_MENU_ITEMS } from './e2eMenuSeed';

export default async function globalSetup(): Promise<void> {
  // E2E_MODE is a server-side bypass gate; the seed itself only needs the DB.
  // Gating on it here meant local runs (E2E_MODE=false in .env) never seeded.
  if (
    !process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)
  ) {
    console.log('[e2e-seed] Supabase env missing — skipping tenant/menu seed');
    return;
  }

  const seeded = await ensureE2EMenu(createE2EClient());

  if (seeded) {
    console.log(
      `[e2e-seed] seeded deployment tenant + ${SEED_CATEGORIES.length} categories and ${SEED_MENU_ITEMS.length} menu items`
    );
  } else {
    console.log('[e2e-seed] deployment tenant already has available menu items — skipping menu seed');
  }
}
