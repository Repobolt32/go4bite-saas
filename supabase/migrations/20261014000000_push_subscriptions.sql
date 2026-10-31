-- push_subscriptions: delivery push tokens for riders.
-- Two transports share one table: 'native' = FCM token (Capacitor APK),
-- 'web' = Web Push endpoint URL (browser/PWA). Restaurant-neutral.

create table if not exists push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  rider_id uuid not null references riders(id) on delete cascade,
  platform text not null check (platform in ('native', 'web')),
  token text not null unique,
  p256dh text,
  auth text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_error_at timestamptz,
  error_count integer not null default 0
);

create index if not exists idx_push_subscriptions_rider_id on push_subscriptions(rider_id);

-- All access flows through server actions using the service role, which
-- bypasses RLS. No policies = no direct client access, matching the
-- deny-by-default posture of the other rider-scoped tables.
alter table push_subscriptions enable row level security;
