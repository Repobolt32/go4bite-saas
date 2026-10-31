export type PushPlatform = 'native' | 'web';

export interface PushSubscriptionRow {
  id: string;
  rider_id: string;
  platform: PushPlatform;
  token: string;
  p256dh: string | null;
  auth: string | null;
  created_at: string;
  updated_at: string;
  last_error_at: string | null;
  error_count: number;
}

export interface SavePushSubscriptionInput {
  platform: PushPlatform;
  token: string;
  p256dh?: string;
  auth?: string;
}

export interface OrderPushContent {
  orderId: string;
  title: string;
  body: string;
}
