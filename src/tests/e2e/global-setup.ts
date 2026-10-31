import { createE2EClient, ensureE2EMenu, SEED_CATEGORIES, SEED_MENU_ITEMS } from './e2eMenuSeed';

export default async function globalSetup(): Promise<void> {
  if (process.env.E2E_MODE !== 'true') {
    console.log('[e2e-seed] E2E_MODE is not "true" — skipping menu seed');
    return;
  }

  const seeded = await ensureE2EMenu(createE2EClient());

  if (seeded) {
    console.log(`[e2e-seed] seeded ${SEED_CATEGORIES.length} categories and ${SEED_MENU_ITEMS.length} menu items`);
  } else {
    console.log('[e2e-seed] available menu items already present — skipping seed');
  }
}
