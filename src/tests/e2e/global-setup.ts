import {
  createE2EClient,
  ensureE2EMenu,
  ensureE2EOwner,
  ensureE2EPlatformAdmin,
  SEED_CATEGORIES,
  SEED_MENU_ITEMS,
} from './e2eMenuSeed';

export default async function globalSetup(): Promise<void> {
  // E2E_MODE is a server-side bypass gate; the seed itself only needs the DB.
  // Gating on it here meant local runs (E2E_MODE=false in .env) never seeded.
  if (
    !process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !(process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)
  ) {
    console.log('[e2e-seed] Supabase env missing — skipping tenant/menu/account seed');
    return;
  }

  const client = createE2EClient();
  const seeded = await ensureE2EMenu(client);

  if (seeded) {
    console.log(
      `[e2e-seed] seeded deployment tenant + ${SEED_CATEGORIES.length} categories and ${SEED_MENU_ITEMS.length} menu items`,
    );
  } else {
    console.log('[e2e-seed] deployment tenant already has available menu items — skipping menu seed');
  }

  // S4-11: account-based identities for the admin and platform login specs.
  const owner = await ensureE2EOwner(client);
  const platform = await ensureE2EPlatformAdmin(client);
  console.log(
    `[e2e-seed] seeded owner membership (${owner.tenant.slug}) and platform admin ${platform.accountId}`,
  );
}
