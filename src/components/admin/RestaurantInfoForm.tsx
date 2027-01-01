'use client';

import { useEffect, useState } from 'react';
import { getRestaurantProfile, saveRestaurantProfile } from '@/app/actions/restaurantProfileActions';
import { useToast } from '@/components/ui/ToastProvider';
import VisitingCardPreview from './VisitingCardPreview';

interface RestaurantInfoFormProps {
  tenantSlug?: string;
}

interface ProfileFormData {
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
  gstRate?: number;
  billFooter?: string;
  taxEnabled?: boolean;
  visiting_card_address?: string;
}

export default function RestaurantInfoForm({ tenantSlug }: RestaurantInfoFormProps = {}) {
  const { push } = useToast();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [stateVal, setStateVal] = useState('');
  const [pincode, setPincode] = useState('');
  const [visitingCardAddress, setVisitingCardAddress] = useState('');
  const [gstin, setGstin] = useState('');
  const [fssaiLicense, setFssaiLicense] = useState('');
  const [isoLicense, setIsoLicense] = useState('');
  const [gstRate, setGstRate] = useState(5);
  const [billFooter, setBillFooter] = useState('');
  const [taxEnabled, setTaxEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const applyProfile = (data: ProfileFormData) => {
    setName(data.name ?? '');
    setEmail(data.email ?? '');
    setPhone(data.phone ?? '');
    setAddress(data.address ?? '');
    setCity(data.city ?? '');
    setStateVal(data.state ?? '');
    setPincode(data.pincode ?? '');
    setGstin(data.gstin ?? '');
    setFssaiLicense(data.fssai_license ?? '');
    setIsoLicense(data.iso_license ?? '');
    setGstRate(data.gstRate ?? 5);
    setBillFooter(data.billFooter ?? '');
    setTaxEnabled(!!data.taxEnabled);
    const savedCardAddress = (data.visiting_card_address ?? '').trim();
    setVisitingCardAddress(savedCardAddress || (data.address ?? ''));
  };

  useEffect(() => {
    let cancelled = false;
    getRestaurantProfile()
      .then((res) => {
        if (cancelled) return;
        if (res.success && res.data) {
          applyProfile(res.data as unknown as ProfileFormData);
        } else if (!res.success && res.error) {
          setError(res.error);
        }
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSubmitting(true);
    try {
      const res = await saveRestaurantProfile({
        name,
        email,
        phone,
        address,
        city,
        state: stateVal,
        pincode,
        gstin,
        taxEnabled,
        fssai_license: fssaiLicense,
        iso_license: isoLicense,
        gstRate,
        billFooter,
        visiting_card_address: visitingCardAddress,
      });
      if (res.success) {
        push('Business information saved.', 'success');
        setSuccess('Business information saved.');
        try {
          const refreshed = await getRestaurantProfile();
          if (refreshed.success && refreshed.data) {
            applyProfile(refreshed.data as unknown as ProfileFormData);
          } else if (!refreshed.success && refreshed.error) {
            setSuccess('');
            setError(refreshed.error);
          }
        } catch {
          // keep current values on refresh failure
        }
      } else {
        setError(res.error ?? 'Failed to save business information');
      }
    } catch {
      setError('Failed to save business information');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="max-w-3xl space-y-6">
      {error && (
        <p role="alert" className="text-sm text-red-600 bg-red-50 border border-red-100 p-3 rounded-xl">
          {error}
        </p>
      )}
      {success && (
        <p role="status" className="text-sm text-green-700 bg-green-50 border border-green-100 p-3 rounded-xl">
          {success}
        </p>
      )}

      {loading ? (
        <p className="text-sm text-slate-400 font-medium">Loading business information…</p>
      ) : null}

      <section
        aria-labelledby="business-identity-heading"
        className="space-y-4 bg-white p-6 rounded-2xl border border-slate-200"
      >
        <div>
          <h2
            id="business-identity-heading"
            className="font-heading text-xl font-bold tracking-tight text-slate-900"
          >
            Business identity
          </h2>
          <p className="text-sm text-slate-500">Shown to your customers on the visiting card.</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <label className="block text-xs font-bold uppercase text-slate-500">
            Business name ★
            <input
              aria-label="Business name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
            />
          </label>

          <label className="block text-xs font-bold uppercase text-slate-500">
            Phone ★
            <input
              aria-label="Phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              required
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
            />
          </label>

          <label className="block text-xs font-bold uppercase text-slate-500">
            Address ★
            <input
              aria-label="Address"
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              required
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
            />
          </label>

          <label className="block text-xs font-bold uppercase text-slate-500">
            City ★
            <input
              aria-label="City"
              type="text"
              value={city}
              onChange={(e) => setCity(e.target.value)}
              required
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
            />
          </label>

          <label className="block text-xs font-bold uppercase text-slate-500">
            State ★
            <input
              aria-label="State"
              type="text"
              value={stateVal}
              onChange={(e) => setStateVal(e.target.value)}
              required
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
            />
          </label>

          <label className="block text-xs font-bold uppercase text-slate-500">
            Pincode ★
            <input
              aria-label="Pincode"
              type="text"
              value={pincode}
              onChange={(e) => setPincode(e.target.value)}
              required
              inputMode="numeric"
              maxLength={6}
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
            />
          </label>

          <label className="block text-xs font-bold uppercase text-slate-500 md:col-span-2">
            Address on visiting card{' '}
            <span className="normal-case font-medium">
              (optional — defaults to the business address)
            </span>
            <textarea
              aria-label="Address on visiting card"
              value={visitingCardAddress}
              onChange={(e) => setVisitingCardAddress(e.target.value)}
              rows={3}
              maxLength={300}
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
            />
          </label>

          <VisitingCardPreview
            profile={{
              name,
              phone,
              visitingCardAddress,
              address,
              city,
              state: stateVal,
              pincode,
            }}
            tenantSlug={tenantSlug}
          />
        </div>
      </section>

      <section
        aria-labelledby="tax-billing-heading"
        className="space-y-4 bg-white p-6 rounded-2xl border border-slate-200"
      >
        <div>
          <h2
            id="tax-billing-heading"
            className="font-heading text-xl font-bold tracking-tight text-slate-900"
          >
            Tax &amp; billing
          </h2>
          <p className="text-sm text-slate-500">Used on printed bills and tax invoices.</p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <label className="block text-xs font-bold uppercase text-slate-500">
            Email ★
            <input
              aria-label="Email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
            />
          </label>

          <label className="block text-xs font-bold uppercase text-slate-500">
            GSTIN ★
            <input
              aria-label="GSTIN"
              type="text"
              value={gstin}
              onChange={(e) => setGstin(e.target.value)}
              required
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900 font-mono"
            />
          </label>

          <div className="space-y-1">
            <label className="flex items-center gap-2 text-sm font-bold text-gray-700">
              <input
                type="checkbox"
                checked={taxEnabled}
                onChange={(e) => setTaxEnabled(e.target.checked)}
                aria-label="Add GST at checkout"
                className="h-4 w-4 rounded border-gray-300"
              />
              Add GST at checkout
            </label>
            <p className="text-xs text-slate-500">
              GST is charged on top of menu prices at checkout. Changes to rate or status affect new
              orders only.
            </p>
          </div>

          <label className="block text-xs font-bold uppercase text-slate-500">
            GST rate % <span className="normal-case font-medium">(used for the printed tax split)</span>
            <input
              aria-label="GST rate"
              type="number"
              min={1}
              max={100}
              value={gstRate}
              onChange={(e) => setGstRate(Number(e.target.value))}
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
            />
          </label>

          <label className="block text-xs font-bold uppercase text-slate-500">
            Bill footer <span className="normal-case font-medium">(optional)</span>
            <input
              aria-label="Bill footer"
              type="text"
              value={billFooter}
              maxLength={120}
              onChange={(e) => setBillFooter(e.target.value)}
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
            />
          </label>

          <label className="block text-xs font-bold uppercase text-slate-500">
            FSSAI licence <span className="normal-case font-medium">(optional)</span>
            <input
              aria-label="FSSAI licence"
              type="text"
              value={fssaiLicense}
              onChange={(e) => setFssaiLicense(e.target.value)}
              inputMode="numeric"
              maxLength={14}
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900 font-mono"
            />
          </label>

          <label className="block text-xs font-bold uppercase text-slate-500">
            ISO licence <span className="normal-case font-medium">(optional)</span>
            <input
              aria-label="ISO licence"
              type="text"
              value={isoLicense}
              onChange={(e) => setIsoLicense(e.target.value)}
              maxLength={40}
              className="w-full mt-1 p-3 border border-slate-200 rounded-xl text-slate-900"
            />
          </label>
        </div>
      </section>

      <button
        type="submit"
        disabled={submitting || loading}
        className="w-full py-3 bg-store-accent text-white rounded-2xl font-black disabled:opacity-50"
      >
        {submitting ? 'Saving…' : 'Save information'}
      </button>
    </form>
  );
}
