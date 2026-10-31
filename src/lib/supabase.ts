import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { Database } from '../types/database.types';

function requireEnv(value: string | undefined, name: string): string {
  if (!value) {
    throw new Error(
      `Missing required env var ${name}. Supabase client cannot be created. ` +
        'Check .env / deployment environment configuration.'
    );
  }
  return value;
}

function getAnonKey(): string {
  return (
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    requireEnv(
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
      'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY'
    )
  );
}

let cachedClient: SupabaseClient<Database> | null = null;

function getClient(): SupabaseClient<Database> {
  if (!cachedClient) {
    cachedClient = createClient<Database>(
      requireEnv(process.env.NEXT_PUBLIC_SUPABASE_URL, 'NEXT_PUBLIC_SUPABASE_URL'),
      getAnonKey()
    );
  }
  return cachedClient;
}

// Lazy proxy: defers env validation to first use so `next build` and CI
// (which run without Supabase env) don't crash, but a misconfigured runtime
// fails loudly instead of silently querying a placeholder project.
export const supabase: SupabaseClient<Database> = new Proxy(
  {} as SupabaseClient<Database>,
  {
    get(_target, prop, receiver) {
      const client = getClient();
      const value = Reflect.get(client as object, prop, receiver);
      return typeof value === 'function' ? value.bind(client) : value;
    },
  }
);
