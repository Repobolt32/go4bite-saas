'use server';

import { createClient } from '@supabase/supabase-js';
import { revalidatePath } from 'next/cache';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { setupEnvAllowed, verifySetupToken } from '@/lib/setupGate';
import { validateOnboardingInput, type OnboardingInput } from '@/types/onboarding';
import { SAMPLE_CATEGORIES, SAMPLE_MENU_ITEMS } from '@/lib/sampleMenu';
import { logger } from '@/lib/logger';

export type ProvisionResult = {
  slug: string;
  cloneCommand: string;
  expiryDate: string;
  menuItems: number;
  adminPassword: string;
};

function istDate(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

export async function provisionRestaurant(
  input: OnboardingInput,
  token: string
): Promise<{ success: boolean; data?: ProvisionResult; error?: string }> {
  try {
    if (!setupEnvAllowed()) {
      return { success: false, error: 'Setup is not available in this environment.' };
    }
    if (!verifySetupToken(token)) {
      return { success: false, error: 'Invalid setup token.' };
    }
    const errs = validateOnboardingInput(input);
    if (errs.length) return { success: false, error: `Invalid fields: ${errs.join(', ')}` };
    const adminPassword = input.adminPassword ?? randomBytes(9).toString('base64url');
    const payload: OnboardingInput = { ...input, adminPassword };

    const licenseUrl = process.env.NEXT_PUBLIC_LICENSE_URL;
    const centralKey = process.env.CENTRAL_SUPABASE_SERVICE_ROLE_KEY;
    if (!licenseUrl || !centralKey) {
      return { success: false, error: 'License env missing: NEXT_PUBLIC_LICENSE_URL / CENTRAL_SUPABASE_SERVICE_ROLE_KEY' };
    }

    const db = createClient(input.supabaseUrl, input.supabaseSecretKey, {
      auth: { persistSession: false },
    });

    // 1. Schema pre-check (actionable guidance, spec §6.1)
    const probe = await db.from('app_settings').select('id').eq('id', 'global').maybeSingle();
    if (probe.error) {
      logger.error('[onboarding] schema probe failed', probe.error);
      return { success: false, error: `Clone DB not ready — run \`npx supabase db push\` first (${probe.error.message})` };
    }

    const now = new Date().toISOString();
    const expiryDate = istDate(input.trialDays);

    // 2. delivery toggle + radius (canonical row)
    const step2 = await db.from('app_settings')
      .upsert({ id: 'global', delivery_enabled: true, max_delivery_radius: input.radiusKm, updated_at: now });
    if (step2.error) return { success: false, error: `Failed to write app_settings: ${step2.error.message}` };
    // 3. resto coordinates (join_batch RPC guard row)
    const step3 = await db.from('app_settings')
      .upsert({ id: '1', resto_lat: input.lat, resto_lng: input.lng, updated_at: now });
    if (step3.error) return { success: false, error: `Failed to write coordinates: ${step3.error.message}` };
    // 4. owner dashboard defaults (online_status kept for backward compat only — spec D1)
    const step4 = await db.from('restaurant_settings')
      .upsert({ id: 1, online_status: true, prep_time_minutes: 20, auto_reject_minutes: 30, updated_at: now });
    if (step4.error) return { success: false, error: `Failed to write restaurant_settings: ${step4.error.message}` };
    // 5. restaurant record (local)
    const step5 = await db.from('restaurants').upsert({
      name: input.name, phone: input.phone, latitude: input.lat, longitude: input.lng,
      restaurant_id: input.slug, active: true, plan_expiry: expiryDate,
      plan_id: 'starter', included_orders: 250, overage_rate: 2.50, updated_at: now,
    }, { onConflict: 'restaurant_id' });
    if (step5.error) {
      return { success: false, error: `Failed to write restaurant record: ${step5.error.message}` };
    }

    // 6. menu: draft if provided, else sample (skip when menu already populated)
    const existing = await db.from('menu_items').select('id').limit(1);
    if (existing.error) return { success: false, error: `Failed to read menu_items: ${existing.error.message}` };
    let menuItems = 0;
    let menuInsertErrors = 0;
    if (!existing.data?.length) {
      const cats = input.menuDraft?.length
        ? [...new Set(input.menuDraft.map(m => m.category))]
        : [...SAMPLE_CATEGORIES];
      const catIds = new Map<string, string>();
      for (const [i, name] of cats.entries()) {
        const { data } = await db.from('categories')
          .insert({ name, display_order: i, is_active: true })
          .select('id').single();
        if (data) catIds.set(name, (data as { id: string }).id);
        else menuInsertErrors++;
      }
      const items = input.menuDraft?.length ? input.menuDraft : SAMPLE_MENU_ITEMS;
      for (const item of items) {
        const { error } = await db.from('menu_items').insert({
          name: item.name, price: item.price, category_id: catIds.get(item.category) ?? null,
          is_available: true, is_veg: (item as { isVeg: boolean }).isVeg,
          description: 'description' in item ? (item as { description?: string }).description ?? null : null,
        });
        if (!error) menuItems++;
        else menuInsertErrors++;
      }
      if (menuInsertErrors && !menuItems) {
        return { success: false, error: `Menu seed failed — the target database has no menu yet and the insert was rejected. Check the Supabase keys/schema (npx supabase db push).` };
      }
    } else {
      menuItems = existing.data.length;
    }
    // Seeded (or confirmed) menu — drop any cached home payload so the first
    // customer visit after setup never serves an empty/prev-clone menu.
    revalidatePath('/');

    // 7. central license registration
    const central = createClient(licenseUrl, centralKey, { auth: { persistSession: false } });
    const { error: licErr } = await central.from('restaurants').upsert({
      restaurant_id: input.slug, name: input.name, phone: input.phone,
      active: true, plan_expiry: expiryDate,
      plan_id: 'starter', included_orders: 250, overage_rate: 2.50,
    }, { onConflict: 'restaurant_id' });
    if (licErr) {
      logger.error('[onboarding] license upsert failed', licErr);
      return { success: false, error: `License registration failed: ${licErr.message}` };
    }

    // 8. persist sanitized onboarding metadata for the clone script (no credentials on disk)
    const {
      adminPassword: _ap,
      supabaseSecretKey: _ssk,
      supabasePublishableKey: _spk,
      supabaseUrl: _su,
      razorpayKeySecret: _rks,
      razorpayWebhookSecret: _rws,
      ...safePayload
    } = payload as unknown as Record<string, unknown>;

    await fs.mkdir(path.join(process.cwd(), 'onboarding'), { recursive: true });
    await fs.writeFile(
      path.join(process.cwd(), 'onboarding', `${input.slug}.json`),
      JSON.stringify(safePayload, null, 2),
      'utf8'
    );

    return {
      success: true,
      data: {
        slug: input.slug,
        cloneCommand: `npm run clone -- ${input.slug}`,
        expiryDate,
        menuItems,
        adminPassword,
      },
    };
  } catch (err) {
    logger.error('[onboarding] provisioning failed', err);
    return { success: false, error: err instanceof Error ? err.message : 'Provisioning failed' };
  }
}
