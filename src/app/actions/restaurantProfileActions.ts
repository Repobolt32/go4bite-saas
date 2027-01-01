'use server';

import { supabaseAdmin } from '@/lib/supabaseAdmin';
import { verifyAdminSession } from '@/lib/auth';
import { revalidatePath } from 'next/cache';
import { logger } from '@/lib/logger';
import { getDeploymentTenantId } from '@/lib/razorpayCredentials';
import { getRequestTenant } from '@/lib/requestTenant';
import { tenantDb } from '@/lib/tenantDb';
import { headers } from 'next/headers';
import { getClientIp } from '@/lib/clientIp';
import { rateLimit } from '@/lib/rateLimit';
import { isValidLatLng } from '@/lib/validation';

const MISSING_TABLE_MESSAGE =
  'Restaurant profile table missing \u2014 run `npx supabase db push` on this clone, then retry.';

function isMissingRestaurantProfileTable(error: { message: string }): boolean {
  return (
    error.message.includes('restaurant_profile') &&
    (error.message.includes('does not exist') || error.message.includes('42P01'))
  );
}

type RestaurantProfileData = {
  name: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  gstin: string;
  fssai_license: string;
  iso_license: string;
  gstRate: number;
  billFooter: string;
  taxEnabled: boolean;
  visiting_card_address: string;
};

const RESTAURANT_NOT_CONFIGURED_MESSAGE =
  'Restaurant is not configured. Set NEXT_PUBLIC_RESTO_ID and run docs/clone-config.sql step 3.';

const EMPTY_PROFILE: RestaurantProfileData = {
  name: '',
  email: '',
  phone: '',
  address: '',
  city: '',
  state: '',
  pincode: '',
  gstin: '',
  fssai_license: '',
  iso_license: '',
  gstRate: 5,
  billFooter: '',
  taxEnabled: false,
  visiting_card_address: '',
};

/**
 * Resolve the tenant for profile reads/writes:
 * - path tenant for slug-routed requests;
 * - deployment bridge only for apex requests;
 * - invalid slugs fail closed (never fall back to the deployment tenant).
 */
async function resolveProfileTenantId(): Promise<
  { ok: true; tenantId: string } | { ok: false; error: string }
> {
  const requestTenant = await getRequestTenant();
  if (requestTenant.kind === 'invalid') {
    return { ok: false, error: requestTenant.error || 'Unknown restaurant' };
  }
  if (requestTenant.kind === 'path') {
    return { ok: true, tenantId: requestTenant.tenant.id };
  }

  try {
    const tenantId = await getDeploymentTenantId();
    if (!tenantId) {
      return { ok: false, error: RESTAURANT_NOT_CONFIGURED_MESSAGE };
    }
    return { ok: true, tenantId };
  } catch (err) {
    logger.error('restaurantProfile tenant resolution failed:', err);
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to resolve tenant',
    };
  }
}

function validateProfile(input: {
  name?: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  pincode?: string;
  gstin?: string;
  fssai_license?: string;
  iso_license?: string;
  gstRate?: number;
  billFooter?: string;
  taxEnabled?: boolean;
  visiting_card_address?: string;
}): { valid: true; normalized: RestaurantProfileData } | { valid: false; error: string } {
  const name = (input.name ?? '').trim();
  if (name.length < 2 || name.length > 120) {
    return { valid: false, error: 'name must be 2-120 characters' };
  }

  const email = (input.email ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { valid: false, error: 'email is invalid' };
  }

  const rawPhone = (input.phone ?? '').trim();
  let phone = rawPhone.replace(/[\s-]/g, '');
  if (phone.startsWith('+91')) {
    phone = phone.slice(3);
  } else if (phone.startsWith('91') && phone.length > 10) {
    phone = phone.slice(2);
  } else if (phone.startsWith('0')) {
    phone = phone.slice(1);
  }
  if (!/^\d{10}$/.test(phone)) {
    return { valid: false, error: 'phone must be 10 digits (strip spaces/-/ +91/0 prefix)' };
  }

  const address = (input.address ?? '').trim();
  if (address.length < 3 || address.length > 200) {
    return { valid: false, error: 'address must be 3-200 characters' };
  }

  const city = (input.city ?? '').trim();
  if (city.length < 2 || city.length > 80) {
    return { valid: false, error: 'city must be 2-80 characters' };
  }

  const state = (input.state ?? '').trim();
  if (state.length < 2 || state.length > 80) {
    return { valid: false, error: 'state must be 2-80 characters' };
  }

  const pincode = (input.pincode ?? '').trim();
  if (!/^\d{6}$/.test(pincode)) {
    return { valid: false, error: 'pincode must be exactly 6 digits' };
  }

  const gstinRaw = (input.gstin ?? '').trim();
  const gstin = gstinRaw.toUpperCase();
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(gstin)) {
    return { valid: false, error: 'gstin is invalid (must be 15 chars, e.g. 07ABCDE1234F1Z5)' };
  }

  const fssaiRaw = (input.fssai_license ?? '').trim();
  if (fssaiRaw !== '' && !/^\d{14}$/.test(fssaiRaw)) {
    return { valid: false, error: 'fssai_license must be exactly 14 digits or empty' };
  }

  const isoRaw = (input.iso_license ?? '').trim();
  if (isoRaw.length > 40) {
    return { valid: false, error: 'iso_license must be at most 40 characters' };
  }

  const gstRate = typeof input.gstRate === 'number' && Number.isFinite(input.gstRate) ? input.gstRate : 5;
  if (gstRate <= 0 || gstRate > 100) {
    return { valid: false, error: 'gstRate must be between 1 and 100' };
  }

  const billFooter = (input.billFooter ?? '').trim();
  if (billFooter.length > 120) {
    return { valid: false, error: 'billFooter must be at most 120 characters' };
  }

  // Outer whitespace is trimmed but internal newlines/layout are preserved.
  const visitingCardAddress = (input.visiting_card_address ?? '').trim();
  if (visitingCardAddress.length > 300) {
    return { valid: false, error: 'visiting_card_address must be at most 300 characters' };
  }

  return {
    valid: true,
    normalized: {
      name,
      email,
      phone,
      address,
      city,
      state,
      pincode,
      gstin,
      fssai_license: fssaiRaw,
      iso_license: isoRaw,
      gstRate,
      billFooter,
      taxEnabled: input.taxEnabled === true,
      visiting_card_address: visitingCardAddress,
    },
  };
}

export async function getRestaurantProfile() {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const resolved = await resolveProfileTenantId();
  if (!resolved.ok) {
    return { success: false, error: resolved.error };
  }

  try {
    const { data, error } = await tenantDb(resolved.tenantId)
      .select(
        'restaurant_profile',
        'name, email, phone, address, city, state, pincode, gstin, fssai_license, iso_license, tax_enabled, gst_rate, bill_footer, visiting_card_address',
      )
      .maybeSingle();

    if (error) {
      logger.error('Failed to read restaurant profile:', error);
      if (isMissingRestaurantProfileTable(error)) {
        return { success: false, error: MISSING_TABLE_MESSAGE };
      }
      return { success: false, error: error.message };
    }

    if (!data) {
      return { success: true, data: { ...EMPTY_PROFILE } };
    }

    const row = data as {
      name?: string | null;
      email?: string | null;
      phone?: string | null;
      address?: string | null;
      city?: string | null;
      state?: string | null;
      pincode?: string | null;
      gstin?: string | null;
      fssai_license?: string | null;
      iso_license?: string | null;
      tax_enabled?: boolean | null;
      gst_rate?: number | string | null;
      bill_footer?: string | null;
      visiting_card_address?: string | null;
    };

    return {
      success: true,
      data: {
        name: row.name ?? '',
        email: row.email ?? '',
        phone: row.phone ?? '',
        address: row.address ?? '',
        city: row.city ?? '',
        state: row.state ?? '',
        pincode: row.pincode ?? '',
        gstin: row.gstin ?? '',
        fssai_license: row.fssai_license ?? '',
        iso_license: row.iso_license ?? '',
        gstRate: Number(row.gst_rate ?? 5),
        billFooter: row.bill_footer ?? '',
        taxEnabled: row.tax_enabled ?? false,
        visiting_card_address: row.visiting_card_address ?? '',
      },
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to load restaurant profile';
    logger.error('getRestaurantProfile failed:', err);
    return { success: false, error: message };
  }
}

export async function getPublicCheckoutConfig(): Promise<{
  success: boolean;
  data?: { taxEnabled: boolean; gstRate: number };
  error?: string;
}> {
  const fallback = { taxEnabled: false, gstRate: 5 };
  try {
    const ip = getClientIp(await headers());
    if (!rateLimit(`checkout_config_${ip}`, 30).allowed) {
      return { success: false, error: 'Too many requests — slow down.' };
    }

    // A slug-routed storefront must show its own restaurant's tax profile. A
    // slug that cannot be resolved fails closed to the safe defaults instead
    // of borrowing the deployment tenant's profile.
    const requestTenant = await getRequestTenant();
    if (requestTenant.kind === 'invalid') {
      return { success: true, data: fallback };
    }
    const tenantId =
      requestTenant.kind === 'path'
        ? requestTenant.tenant.id
        : await getDeploymentTenantId();
    if (!tenantId) return { success: true, data: fallback };

    const { data, error } = await tenantDb(tenantId)
      .select('restaurant_profile', 'tax_enabled, gst_rate')
      .maybeSingle();
    if (error) {
      logger.error('getPublicCheckoutConfig read failed:', error);
      return { success: true, data: fallback };
    }
    const profile = data as { tax_enabled?: boolean | null; gst_rate?: number | string | null } | null;
    return {
      success: true,
      data: {
        taxEnabled: profile?.tax_enabled ?? false,
        gstRate: Number(profile?.gst_rate ?? 5),
      },
    };
  } catch (err) {
    logger.error('getPublicCheckoutConfig failed:', err);
    return { success: true, data: fallback };
  }
}

export async function saveRestaurantProfile(input: {
  name: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  gstin: string;
  fssai_license?: string;
  iso_license?: string;
  gstRate?: number;
  billFooter?: string;
  taxEnabled?: boolean;
  visiting_card_address?: string;
}) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  const validation = validateProfile(input);
  if (!validation.valid) {
    return { success: false, error: validation.error };
  }

  const resolved = await resolveProfileTenantId();
  if (!resolved.ok) {
    return { success: false, error: resolved.error };
  }

  try {
    const f = validation.normalized;
    const { error } = await tenantDb(resolved.tenantId).upsert(
      'restaurant_profile',
      {
        restaurant_id: resolved.tenantId,
        name: f.name,
        email: f.email,
        phone: f.phone,
        address: f.address,
        city: f.city,
        state: f.state,
        pincode: f.pincode,
        gstin: f.gstin,
        fssai_license: f.fssai_license === '' ? null : f.fssai_license,
        iso_license: f.iso_license === '' ? null : f.iso_license,
        gst_rate: f.gstRate,
        bill_footer: f.billFooter === '' ? null : f.billFooter,
        tax_enabled: input.taxEnabled === true,
        visiting_card_address:
          f.visiting_card_address === '' ? null : f.visiting_card_address,
        updated_at: new Date().toISOString(),
      },
      'restaurant_id',
    );

    if (error) {
      logger.error('Failed to save restaurant profile:', error);
      if (isMissingRestaurantProfileTable(error)) {
        return { success: false, error: MISSING_TABLE_MESSAGE };
      }
      return { success: false, error: error.message };
    }

    revalidatePath('/admin/settings');

    return { success: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to save restaurant profile';
    logger.error('saveRestaurantProfile failed:', err);
    return { success: false, error: message };
  }
}

export async function saveRestaurantLocation(input: { lat: number; lng: number }) {
  const auth = await verifyAdminSession();
  if (!auth.success) return { success: false, error: auth.error };

  if (!isValidLatLng(input.lat, input.lng) || (input.lat === 0 && input.lng === 0)) {
    return { success: false, error: 'Enter a valid restaurant latitude and longitude.' };
  }

  let tenantId: string | null;
  try {
    tenantId = await getDeploymentTenantId();
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to resolve tenant';
    logger.error('saveRestaurantLocation tenant resolution failed:', err);
    return { success: false, error: message };
  }

  if (!tenantId) {
    return {
      success: false,
      error: 'Restaurant is not configured. Set NEXT_PUBLIC_RESTO_ID and run docs/clone-config.sql step 3.',
    };
  }

  try {
    const { error } = await supabaseAdmin.from('app_settings').upsert({
      id: '1',
      resto_lat: input.lat,
      resto_lng: input.lng,
    });

    if (error) {
      logger.error('Failed to save restaurant location:', error);
      return { success: false, error: error.message };
    }

    const { error: restaurantError } = await supabaseAdmin
      .from('restaurants')
      .update({
        latitude: input.lat,
        longitude: input.lng,
        updated_at: new Date().toISOString(),
      })
      .eq('restaurant_id', tenantId);

    if (restaurantError) {
      logger.error('Failed to sync restaurant location:', restaurantError);
      return { success: false, error: restaurantError.message };
    }

    revalidatePath('/admin/settings');
    revalidatePath('/');
    revalidatePath('/checkout');

    return { success: true, data: { lat: input.lat, lng: input.lng } };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to save restaurant location';
    logger.error('saveRestaurantLocation failed:', err);
    return { success: false, error: message };
  }
}
