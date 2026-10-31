'use client';

import { useState } from 'react';
import { provisionRestaurant, type ProvisionResult } from '@/app/actions/onboardingActions';
import { slugifyResto, validateOnboardingInput, type OnboardingInput, type MenuDraftItem } from '@/types/onboarding';
import MapPinPicker from '@/components/setup/MapPinPicker';
import MenuPhotoStep from '@/components/setup/MenuPhotoStep';
import MenuReviewTable from '@/components/setup/MenuReviewTable';

type Props = {
  apiKey?: string;
};

export default function OnboardingForm({ apiKey }: Props) {
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [tagline, setTagline] = useState('');
  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [lat, setLat] = useState(0);
  const [lng, setLng] = useState(0);
  const [radiusKm, setRadiusKm] = useState(7);
  const [trialDays, setTrialDays] = useState(7);
  const [supabaseUrl, setSupabaseUrl] = useState('https://abc.supabase.co');
  const [supabasePublishableKey, setSupabasePublishableKey] = useState('pub');
  const [supabaseSecretKey, setSupabaseSecretKey] = useState('sec');
  const [razorpayKeyId, setRazorpayKeyId] = useState('');
  const [razorpayKeySecret, setRazorpayKeySecret] = useState('');
  const [razorpayWebhookSecret, setRazorpayWebhookSecret] = useState('');
  const [mapsKey, setMapsKey] = useState('');
  const [browserMapsKey, setBrowserMapsKey] = useState('');
  const [deployUrl, setDeployUrl] = useState('');
  const [token, setToken] = useState('');

  const [menuDraft, setMenuDraft] = useState<MenuDraftItem[] | null>(null);
  const [menuConfirmed, setMenuConfirmed] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ProvisionResult | null>(null);

  const handleNameChange = (v: string) => {
    setName(v);
    if (!slugEdited) setSlug(slugifyResto(v));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const draft = menuConfirmed && menuDraft ? menuDraft : undefined;
    const input: OnboardingInput = {
      slug: slug || slugifyResto(name),
      name, tagline, city, address, email, phone, lat, lng, radiusKm: Number(radiusKm), trialDays: Number(trialDays),
      supabaseUrl, supabasePublishableKey, supabaseSecretKey,
      razorpayKeyId: razorpayKeyId || undefined,
      razorpayKeySecret: razorpayKeySecret || undefined,
      razorpayWebhookSecret: razorpayWebhookSecret || undefined,
      mapsKey: mapsKey || undefined,
      browserMapsKey: browserMapsKey || undefined,
      deployUrl: deployUrl || undefined,
      menuDraft: draft,
    };
    const errs = validateOnboardingInput(input);
    if (errs.length) {
      setError(`Invalid fields: ${errs.join(', ')}`);
      return;
    }
    if (!token) {
      setError('Invalid fields: token');
      return;
    }
    setSubmitting(true);
    try {
      const res = await provisionRestaurant(input, token);
      if (res.success && res.data) setResult(res.data);
      else setError(res.error ?? 'Failed');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    } finally {
      setSubmitting(false);
    }
  };

  if (result) {
    return (
      <div className="max-w-xl mx-auto bg-white border border-black/5 p-8 rounded-[2.5rem] shadow-xl space-y-4">
        <h2 className="font-display text-store-ink text-3xl font-black">Restaurant created</h2>
        <p className="text-sm text-store-muted">Slug: <span className="text-store-ink font-mono">{result.slug}</span></p>
        <div className="p-3 bg-store-bg rounded-xl border border-black/5">
          <code className="text-store-accent text-sm">{result.cloneCommand}</code>
        </div>
        <p className="text-sm text-store-muted">Admin password: <span className="text-store-ink font-mono">{result.adminPassword}</span></p>
        <p className="text-sm text-store-muted">Expiry: {result.expiryDate}</p>
        <p className="text-sm text-store-muted">Menu items: {result.menuItems}</p>
        <p className="text-sm text-amber-700 bg-amber-50 border border-amber-100 p-3 rounded-xl">
          Manual step: docs/clone-config.sql still needs lat/lng — set them per clone.
        </p>
        <ol className="text-sm text-store-muted list-decimal list-inside space-y-1 pt-2">
          <li><code>cd ../go4bite-{result.slug}</code></li>
          <li><code>npm run dev</code> to smoke-test</li>
          <li>Deploy to Vercel</li>
          <li>Open the customer link + log into <code>/admin/orders</code></li>
        </ol>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="max-w-2xl mx-auto space-y-6 bg-white border border-black/5 p-8 rounded-[2.5rem] shadow-xl">
      <h1 className="font-display text-store-ink text-3xl font-black">Setup a new restaurant</h1>

      {error && <p className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl"> {error} </p>}

      <label className="block text-xs font-bold uppercase text-store-muted">
        Restaurant name
        <input aria-label="Restaurant name" value={name} onChange={(e) => handleNameChange(e.target.value)} className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" required />
      </label>

      <label className="block text-xs font-bold uppercase text-store-muted">
        Slug
        <input aria-label="Slug" value={slug} onChange={(e) => { setSlug(e.target.value); setSlugEdited(true); }} className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" placeholder="auto from name" />
      </label>

      <label className="block text-xs font-bold uppercase text-store-muted">
        Tagline
        <input aria-label="Tagline" value={tagline} onChange={(e) => setTagline(e.target.value)} className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" required />
      </label>

      <label className="block text-xs font-bold uppercase text-store-muted">
        City
        <input aria-label="City" value={city} onChange={(e) => setCity(e.target.value)} className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" required />
      </label>

      <label className="block text-xs font-bold uppercase text-store-muted">
        Address
        <input aria-label="Address" value={address} onChange={(e) => setAddress(e.target.value)} className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" required />
      </label>

      <label className="block text-xs font-bold uppercase text-store-muted">
        Email
        <input aria-label="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" required />
      </label>

      <label className="block text-xs font-bold uppercase text-store-muted">
        Phone
        <input aria-label="Phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+919812345678" className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" required />
      </label>

      <div className="grid grid-cols-2 gap-3">
        <label className="block text-xs font-bold uppercase text-store-muted">
          Radius km
          <input aria-label="Radius" type="number" value={radiusKm} onChange={(e) => setRadiusKm(Number(e.target.value))} className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" />
        </label>
        <label className="block text-xs font-bold uppercase text-store-muted">
          Trial days
          <input aria-label="Trial days" type="number" value={trialDays} onChange={(e) => setTrialDays(Number(e.target.value))} className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" />
        </label>
      </div>

      <div className="space-y-2">
        <p className="text-xs font-bold uppercase text-store-muted">Location</p>
        <MapPinPicker apiKey={apiKey} initial={{ lat, lng }} onChange={(p) => { setLat(p.lat); setLng(p.lng); }} />
      </div>

      <label className="block text-xs font-bold uppercase text-store-muted">
        Supabase URL
        <input aria-label="Supabase URL" value={supabaseUrl} onChange={(e) => setSupabaseUrl(e.target.value)} placeholder="https://abc.supabase.co" className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" required />
      </label>
      <label className="block text-xs font-bold uppercase text-store-muted">
        Supabase Publishable Key
        <input aria-label="Supabase Publishable Key" value={supabasePublishableKey} onChange={(e) => setSupabasePublishableKey(e.target.value)} className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" required />
      </label>
      <label className="block text-xs font-bold uppercase text-store-muted">
        Supabase Secret Key
        <input aria-label="Supabase Secret Key" value={supabaseSecretKey} onChange={(e) => setSupabaseSecretKey(e.target.value)} className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" required />
      </label>

      <div className="space-y-3 rounded-2xl border border-black/10 bg-store-bg p-4">
        <p className="text-xs font-bold uppercase text-store-muted">Google Maps keys (required)</p>
        <p className="text-xs text-store-muted">
          Server key: Routes API only. Browser key: Maps JavaScript API, restricted to this clone&apos;s domain.
        </p>
        <label className="block">Google Maps Server Key<input aria-label="Google Maps Server Key" value={mapsKey} onChange={(e) => setMapsKey(e.target.value)} className="w-full mt-1 p-2 bg-white border border-black/10 rounded-xl text-store-ink" /></label>
        <label className="block">Google Maps Browser Key<input aria-label="Google Maps Browser Key" value={browserMapsKey} onChange={(e) => setBrowserMapsKey(e.target.value)} className="w-full mt-1 p-2 bg-white border border-black/10 rounded-xl text-store-ink" /></label>
      </div>

      <details className="text-xs text-store-muted">
        <summary className="cursor-pointer uppercase font-bold">Optional (Razorpay, Deploy)</summary>
        <div className="space-y-3 mt-3">
          <label className="block">Razorpay Key Id<input aria-label="Razorpay Key Id" value={razorpayKeyId} onChange={(e) => setRazorpayKeyId(e.target.value)} className="w-full mt-1 p-2 bg-white border border-black/10 rounded-xl text-store-ink" /></label>
          <label className="block">Razorpay Key Secret<input aria-label="Razorpay Key Secret" value={razorpayKeySecret} onChange={(e) => setRazorpayKeySecret(e.target.value)} className="w-full mt-1 p-2 bg-white border border-black/10 rounded-xl text-store-ink" /></label>
          <label className="block">Razorpay Webhook Secret<input aria-label="Razorpay Webhook Secret" value={razorpayWebhookSecret} onChange={(e) => setRazorpayWebhookSecret(e.target.value)} className="w-full mt-1 p-2 bg-white border border-black/10 rounded-xl text-store-ink" /></label>
          <label className="block">Deploy URL<input aria-label="Deploy URL" value={deployUrl} onChange={(e) => setDeployUrl(e.target.value)} placeholder="https://..." className="w-full mt-1 p-2 bg-white border border-black/10 rounded-xl text-store-ink" /></label>
        </div>
      </details>

      <MenuPhotoStep token={token} onExtract={(items) => { setMenuDraft(items); setMenuConfirmed(false); }} />
      {menuDraft && (
        <MenuReviewTable
          items={menuDraft}
          onChange={(next) => { setMenuDraft(next); setMenuConfirmed(false); }}
          onUse={() => setMenuConfirmed(true)}
        />
      )}
      <p className="text-xs text-store-muted">
        Skip this step to start with a sample menu — edit it later in the admin dashboard.
      </p>

      <label className="block text-xs font-bold uppercase text-store-muted">
        Setup token
        <input aria-label="Setup token" value={token} onChange={(e) => setToken(e.target.value)} className="w-full mt-1 p-3 bg-white border border-black/10 rounded-xl text-store-ink" required />
      </label>

      <button type="submit" disabled={submitting} className="w-full py-4 bg-store-accent text-white rounded-2xl font-black disabled:opacity-50">
        {submitting ? 'Creating…' : 'Create restaurant'}
      </button>
    </form>
  );
}
