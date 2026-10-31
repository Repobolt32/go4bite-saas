'use server';

import { getLicenseState } from '@/lib/license';
import { logger } from '@/lib/logger';

export type PublicLicenseState = { locked: boolean };

export async function getPublicLicenseState(): Promise<PublicLicenseState> {
  try {
    const state = await getLicenseState();
    return { locked: state === 'locked' };
  } catch (error) {
    logger.warn('[license] public state check failed, failing open', { error });
    return { locked: false };
  }
}
