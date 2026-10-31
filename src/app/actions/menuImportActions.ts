'use server';

import { headers } from 'next/headers';
import { setupEnvAllowed, verifySetupToken } from '@/lib/setupGate';
import { extractMenuFromPhotos } from '@/lib/menuAi';
import { isVertexConfigured } from '@/lib/gcpVertex';
import { rateLimit } from '@/lib/rateLimit';
import { getClientIp } from '@/lib/clientIp';
import { logger } from '@/lib/logger';
import type { MenuDraftItem } from '@/types/onboarding';

const MAX_IMAGES = 4;
const MAX_BASE64_CHARS = 6_000_000;

export async function extractMenuDraft(
  images: { mimeType: string; base64: string }[],
  token: string
): Promise<{ success: boolean; data?: MenuDraftItem[]; error?: string }> {
  try {
    if (!setupEnvAllowed()) return { success: false, error: 'Setup is not available in this environment.' };
    if (!verifySetupToken(token)) return { success: false, error: 'Invalid setup token.' };

    const clientHeaders = await headers();
    const limit = rateLimit(`menu_ai_${getClientIp(clientHeaders)}`, 10);
    if (!limit.allowed) return { success: false, error: 'Too many menu reads — try again later.' };

    if (!Array.isArray(images) || images.length < 1 || images.length > MAX_IMAGES) {
      return { success: false, error: `Upload between 1 and ${MAX_IMAGES} photos.` };
    }
    for (const img of images) {
      if (!img?.base64 || !img.mimeType?.startsWith('image/')) {
        return { success: false, error: 'Invalid image payload.' };
      }
      if (img.base64.length > MAX_BASE64_CHARS) {
        return { success: false, error: 'Image too large — use photos under 5MB each.' };
      }
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey && !isVertexConfigured()) {
      return { success: false, error: 'GEMINI_API_KEY is not set on this machine.' };
    }

    const items = await extractMenuFromPhotos({ apiKey, images });
    logger.log('[menu-ai] extracted items', { count: items.length });
    return { success: true, data: items };
  } catch (err) {
    logger.error('[menu-ai] extraction failed', err);
    return { success: false, error: err instanceof Error ? err.message : 'Menu read failed' };
  }
}
