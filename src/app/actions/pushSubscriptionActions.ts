'use server';

import { getRiderSession } from './riderActions.server';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { logger } from '@/lib/logger';
import type { SavePushSubscriptionInput } from '@/types/push';

type ActionResult = { success: boolean; error?: string };

export async function savePushSubscription(input: SavePushSubscriptionInput): Promise<ActionResult> {
  try {
    const session = await getRiderSession();
    if (!session.success || !session.rider) {
      return { success: false, error: session.error || 'Unauthorized' };
    }
    // P3: push alerts are tenant-filtered, so registration requires a tenant claim.
    if (!(session.rider as { restaurantId?: string | null }).restaurantId) {
      return { success: false, error: 'No active restaurant membership' };
    }

    const token = typeof input?.token === 'string' ? input.token.trim() : '';
    if (token.length < 16 || token.length > 4096) {
      return { success: false, error: 'Invalid push token' };
    }
    if (input.platform === 'web' && !token.startsWith('https://')) {
      return { success: false, error: 'Invalid push endpoint' };
    }
    if (input.platform !== 'native' && input.platform !== 'web') {
      return { success: false, error: 'Invalid platform' };
    }

    // P8: a push token is proof of possession of one device. Never let a
    // different rider claim an existing token (would hijack notifications).
    const { data: existing, error: ownerError } = await supabaseAdmin
      .from('push_subscriptions')
      .select('rider_id')
      .eq('token', token)
      .maybeSingle();
    if (ownerError) {
      logger.error('savePushSubscription owner lookup failed:', ownerError);
      return { success: false, error: ownerError.message };
    }
    if (existing && existing.rider_id !== session.rider.id) {
      return { success: false, error: 'Push token already registered to another rider' };
    }

    const { error } = await supabaseAdmin
      .from('push_subscriptions')
      .upsert(
        {
          rider_id: session.rider.id,
          platform: input.platform,
          token,
          p256dh: input.p256dh ?? null,
          auth: input.auth ?? null,
        },
        { onConflict: 'token' },
      );
    if (error) {
      logger.error('savePushSubscription failed:', error);
      return { success: false, error: error.message };
    }
    return { success: true };
  } catch (err) {
    logger.error('savePushSubscription threw:', err);
    return { success: false, error: 'Could not save push subscription' };
  }
}

export async function deletePushSubscription(token: string): Promise<ActionResult> {
  try {
    const session = await getRiderSession();
    if (!session.success || !session.rider) {
      return { success: false, error: session.error || 'Unauthorized' };
    }
    // P3: push alerts are tenant-filtered, so registration requires a tenant claim.
    if (!(session.rider as { restaurantId?: string | null }).restaurantId) {
      return { success: false, error: 'No active restaurant membership' };
    }

    const { error } = await supabaseAdmin
      .from('push_subscriptions')
      .delete()
      .eq('token', token)
      .eq('rider_id', session.rider.id);
    if (error) {
      logger.error('deletePushSubscription failed:', error);
      return { success: false, error: error.message };
    }
    return { success: true };
  } catch (err) {
    logger.error('deletePushSubscription threw:', err);
    return { success: false, error: 'Could not delete push subscription' };
  }
}
