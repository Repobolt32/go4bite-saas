export interface MenuDraftItem {
  name: string;
  price: number;
  category: string;
  isVeg: boolean;
  description?: string;
}

export interface OnboardingInput {
  slug: string;
  name: string;
  tagline: string;
  city: string;
  address: string;
  email: string;
  phone: string;
  lat: number;
  lng: number;
  radiusKm: number;
  trialDays: number;
  adminPassword?: string;
  supabaseUrl: string;
  supabasePublishableKey: string;
  supabaseSecretKey: string;
  razorpayKeyId?: string;
  razorpayKeySecret?: string;
  razorpayWebhookSecret?: string;
  mapsKey?: string;
  browserMapsKey?: string;
  deployUrl?: string;
  menuDraft?: MenuDraftItem[];
}

const SLUG_RE = /^[a-z0-9-]{3,40}$/;
const PHONE_RE = /^\+\d{10,15}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function slugifyResto(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

export function validateOnboardingInput(input: unknown): string[] {
  const i = input as Partial<OnboardingInput>;
  const errs: string[] = [];
  if (!i || typeof i !== 'object') return ['input'];
  if (!i.slug || !SLUG_RE.test(i.slug)) errs.push('slug');
  if (!i.name || !i.name.trim()) errs.push('name');
  if (!i.tagline) errs.push('tagline');
  if (!i.city) errs.push('city');
  if (!i.address || !i.address.trim()) errs.push('address');
  if (!i.email || !EMAIL_RE.test(i.email)) errs.push('email');
  if (!i.phone || !PHONE_RE.test(i.phone)) errs.push('phone');
  if (typeof i.lat !== 'number' || i.lat < -90 || i.lat > 90) errs.push('lat');
  if (typeof i.lng !== 'number' || i.lng < -180 || i.lng > 180) errs.push('lng');
  if (i.lat === 0 && i.lng === 0) errs.push('location');
  if (typeof i.radiusKm !== 'number' || i.radiusKm < 1 || i.radiusKm > 50) errs.push('radiusKm');
  if (typeof i.trialDays !== 'number' || i.trialDays < 1 || i.trialDays > 90) errs.push('trialDays');
  if (i.adminPassword !== undefined && i.adminPassword.length < 8) errs.push('adminPassword');
  try {
    const u = new URL(String(i.supabaseUrl));
    if (u.protocol !== 'https:' || !/^[a-z0-9_-]+\.supabase\.co$/i.test(u.hostname)) {
      errs.push('supabaseUrl');
    }
  } catch {
    errs.push('supabaseUrl');
  }
  if (!i.supabasePublishableKey) errs.push('supabasePublishableKey');
  if (!i.supabaseSecretKey) errs.push('supabaseSecretKey');
  if (!i.mapsKey) errs.push('mapsKey');
  if (!i.browserMapsKey) errs.push('browserMapsKey');
  if (i.deployUrl) {
    try {
      if (new URL(i.deployUrl).protocol !== 'https:') errs.push('deployUrl');
    } catch {
      errs.push('deployUrl');
    }
  }
  return errs;
}
