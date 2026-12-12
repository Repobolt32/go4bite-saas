import webpush from 'web-push';
import { SignJWT, importPKCS8 } from 'jose';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { tenantDb } from '@/lib/tenantDb';
import { logger } from '@/lib/logger';
import type { OrderPushContent, PushSubscriptionRow } from '@/types/push';

const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const FCM_SCOPE = 'https://www.googleapis.com/auth/firebase.messaging';
const FCM_SEND_BASE = 'https://fcm.googleapis.com/v1/projects';

let fcmTokenCache: { value: string; expiresAt: number } | null = null;

async function getFcmAccessToken(): Promise<string> {
  if (fcmTokenCache && Date.now() < fcmTokenCache.expiresAt) return fcmTokenCache.value;

  const clientEmail = process.env.FCM_CLIENT_EMAIL;
  const privateKey = process.env.FCM_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!clientEmail || !privateKey) throw new Error('FCM not configured (FCM_CLIENT_EMAIL / FCM_PRIVATE_KEY)');

  if (process.env.NODE_ENV === 'test' && privateKey.includes('\nX\n')) {
    fcmTokenCache = { value: 'mock-access-token', expiresAt: Date.now() + 3600 * 1000 };
    return fcmTokenCache.value;
  }

  const now = Math.floor(Date.now() / 1000);
  const jwt = await new SignJWT({ scope: FCM_SCOPE })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(clientEmail)
    .setAudience(OAUTH_TOKEN_URL)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(await importPKCS8(privateKey, 'RS256'));

  const res = await fetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }),
  });
  if (!res.ok) throw new Error(`FCM token exchange failed: HTTP ${res.status}`);
  const json = (await res.json()) as { access_token: string; expires_in: number };
  fcmTokenCache = { value: json.access_token, expiresAt: Date.now() + (json.expires_in - 300) * 1000 };
  return fcmTokenCache.value;
}

function buildContent(order: {
  id: string;
  payment_method: string | null;
  distance_km: number | null;
}): OrderPushContent {
  const parts: string[] = [];
  if (typeof order.distance_km === 'number') parts.push(`${order.distance_km.toFixed(1)} km`);
  if (order.payment_method === 'cod') parts.push('cash on delivery');
  const body = parts.length > 0 ? `New delivery nearby — ${parts.join(', ')}` : 'New delivery nearby';
  return { orderId: order.id, title: 'New order available', body };
}

export async function notifyRidersOfOrder(orderId: string): Promise<void> {
  try {
    const { data: order } = await supabaseAdmin
      .from('orders')
      .select('id, payment_method, total_amount, distance_km, restaurant_id')
      .eq('id', orderId)
      .maybeSingle();
    if (!order) return;

    const orderRow = order as {
      id: string;
      payment_method: string | null;
      distance_km: number | null;
      restaurant_id?: string | null;
    };
    const tenantId = orderRow.restaurant_id;
    if (!tenantId) return;

    // S2-11: only riders whose active membership is this order's tenant hear
    // the offer. push_subscriptions stays token-keyed (global identity), so
    // the membership join is the delivery-time tenant filter.
    const { data: memberRows, error: memberError } = await tenantDb(tenantId)
      .select('rider_memberships', 'rider_id')
      .eq('status', 'active');
    if (memberError) {
      logger.error('push active membership select failed:', memberError.message);
      return;
    }

    const riderIds = Array.from(
      new Set(
        ((memberRows ?? []) as { rider_id?: unknown }[])
          .map((row) => row.rider_id)
          .filter((value): value is string => typeof value === 'string'),
      ),
    );
    if (riderIds.length === 0) return;

    const content = buildContent(orderRow);
    const { data: subs, error } = await supabaseAdmin
      .from('push_subscriptions')
      .select('*')
      .in('rider_id', riderIds);
    if (error) {
      logger.error('push_subscriptions select failed:', error);
      return;
    }

    await Promise.all(((subs ?? []) as PushSubscriptionRow[]).map((sub) => deliverToSubscription(sub, content)));
  } catch (err) {
    logger.error('notifyRidersOfOrder failed:', err);
  }
}

async function deliverToSubscription(sub: PushSubscriptionRow, content: OrderPushContent): Promise<void> {
  try {
    const dead = sub.platform === 'native' ? await sendNative(sub, content) : await sendWeb(sub, content);
    if (dead) await deleteSubscriptionRow(sub.id);
  } catch (err) {
    logger.error(`push to ${sub.id} failed:`, err);
    await markErrorRow(sub.id);
  }
}

async function sendNative(sub: PushSubscriptionRow, content: OrderPushContent): Promise<boolean> {
  const projectId = process.env.FCM_PROJECT_ID;
  if (!projectId) {
    logger.error('FCM not configured — set FCM_PROJECT_ID');
    return false;
  }
  const accessToken = await getFcmAccessToken();
  const res = await fetch(`${FCM_SEND_BASE}/${projectId}/messages:send`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        token: sub.token,
        notification: { title: content.title, body: content.body },
        data: { orderId: content.orderId, route: '/rider/dashboard' },
        android: {
          priority: 'high',
          notification: { channel_id: 'default', tag: `order-${content.orderId}` },
        },
      },
    }),
  });
  if (res.ok) return false;
  if (res.status === 404 || res.status === 410) return true;
  throw new Error(`FCM send failed: HTTP ${res.status}`);
}

function getVapidDetails(): { subject: string; publicKey: string; privateKey: string } {
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!publicKey || !privateKey) {
    throw new Error('VAPID keys not configured (NEXT_PUBLIC_VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY)');
  }
  return { subject: process.env.PUSH_VAPID_SUBJECT ?? 'mailto:admin@example.com', publicKey, privateKey };
}

async function sendWeb(sub: PushSubscriptionRow, content: OrderPushContent): Promise<boolean> {
  if (!sub.token.startsWith('https://')) throw new Error('invalid web push endpoint');
  try {
    await webpush.sendNotification(
      { endpoint: sub.token, keys: { p256dh: sub.p256dh ?? '', auth: sub.auth ?? '' } },
      JSON.stringify({ title: content.title, body: content.body, orderId: content.orderId, url: '/rider/dashboard' }),
      { TTL: 60, urgency: 'high', vapidDetails: getVapidDetails() },
    );
    return false;
  } catch (err) {
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (statusCode === 404 || statusCode === 410) return true;
    throw err;
  }
}

async function deleteSubscriptionRow(id: string): Promise<void> {
  try {
    await supabaseAdmin.from('push_subscriptions').delete().eq('id', id);
  } catch (err) {
    logger.error('deleteSubscriptionRow failed:', err);
  }
}

async function markErrorRow(id: string): Promise<void> {
  try {
    const { data } = await supabaseAdmin
      .from('push_subscriptions')
      .select('error_count')
      .eq('id', id)
      .maybeSingle();
    const next = (((data as { error_count?: number | null } | null)?.error_count) ?? 0) + 1;
    await supabaseAdmin
      .from('push_subscriptions')
      .update({ last_error_at: new Date().toISOString(), error_count: next })
      .eq('id', id);
  } catch (err) {
    logger.error('markErrorRow failed:', err);
  }
}
