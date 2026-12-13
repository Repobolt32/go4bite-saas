'use server';

import type { MenuDraftItem } from '@/types/onboarding';

/**
 * S4-06: the setup-token-gated menu photo import is retired with the legacy
 * setup surface. Restaurant provisioning now runs on the platform operator
 * surface at /platform, which seeds an empty starter menu.
 *
 * The export is kept so the retired setup component still type-checks; it
 * performs no AI call and never accepts a setup token.
 */

const RETIRED =
  'Legacy setup menu import has been retired. Provision restaurants through the platform operator surface at /platform.';

export async function extractMenuDraft(
  _images: { mimeType: string; base64: string }[],
  _token: string
): Promise<{ success: boolean; data?: MenuDraftItem[]; error?: string }> {
  return { success: false, error: RETIRED };
}
