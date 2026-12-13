'use server';

/**
 * S4-06: the legacy setup-token provisioning path is retired.
 *
 * The old action opened a Supabase client with caller-supplied
 * `supabaseUrl`/`supabaseSecretKey` (an arbitrary-database-write primitive
 * gated only by a dev setup token, see spec decision 7). Tenant provisioning
 * is now platform-operator-only through `provisionTenant` in
 * `src/app/actions/platformActions.ts`, which calls the atomic
 * credential-free `provision_tenant` RPC.
 *
 * This export is kept only so the retired `/setup` form still type-checks; it
 * never reads a setup token, never opens a database client, and always fails.
 */

export type ProvisionResult = {
  slug: string;
  cloneCommand: string;
  expiryDate: string;
  menuItems: number;
  adminPassword: string;
};

const RETIRED =
  'Legacy setup has been retired. Provision restaurants through the platform operator surface at /platform.';

export async function provisionRestaurant(
  _input: unknown,
  _token: string
): Promise<{ success: boolean; data?: ProvisionResult; error?: string }> {
  return { success: false, error: RETIRED };
}
