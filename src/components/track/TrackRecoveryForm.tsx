"use client";

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { recoverOrdersByPhone } from '@/app/actions/trackActions';
import { CUSTOMER_CACHE_KEY, readCustomerCache } from '@/lib/customerCache';

export default function TrackRecoveryForm() {
  const router = useRouter();
  const [phone, setPhone] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPhone(readCustomerCache()?.phone ?? '');
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = phone.trim();
    if (!/^\d{10}$/.test(trimmed)) {
      setError('Invalid phone');
      return;
    }
    setPending(true);
    setError(null);
    try {
      const result = await recoverOrdersByPhone(trimmed);
      if (!result.success) {
        setError(result.error ?? 'Failed to load orders');
        return;
      }
      const data = result.data ?? [];
      if (data.length === 0) {
        setError('No orders found for this number.');
        return;
      }
      try {
        const existing = readCustomerCache();
        if (existing) {
          const merged = { ...existing, phone: trimmed };
          localStorage.setItem(CUSTOMER_CACHE_KEY, JSON.stringify(merged));
        } else {
          const minimal = {
            name: '',
            phone: trimmed,
            address: '',
            lat: null,
            lng: null,
            savedAt: Date.now(),
          };
          localStorage.setItem(CUSTOMER_CACHE_KEY, JSON.stringify(minimal));
        }
      } catch {
        // private mode — silent fail
      }
      router.refresh();
    } catch {
      setError('Failed to load orders');
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="w-full mt-6 bg-white rounded-bento p-6 shadow-xl shadow-primary/20 border border-gray-100">
      <form onSubmit={handleSubmit} className="w-full">
        <label htmlFor="track-phone" className="block text-sm font-bold text-gray-700 mb-2">
          Phone number
        </label>
        <input
          id="track-phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          maxLength={10}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          placeholder="Enter 10-digit phone number"
          className="w-full px-4 py-3 rounded-2xl border border-gray-200 focus:outline-none focus:ring-2 focus:ring-primary/30 focus:border-primary text-gray-900 placeholder:text-gray-400"
        />
        {error ? (
          <p role="alert" className="mt-3 text-sm font-medium text-red-600">
            {error}
          </p>
        ) : null}
        <button
          type="submit"
          disabled={pending}
          className="w-full mt-4 py-4 bg-primary text-white rounded-2xl font-bold shadow-xl shadow-primary/20 hover:opacity-95 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {pending ? 'Finding...' : 'Find my orders'}
        </button>
      </form>
    </div>
  );
}
