'use client';

import { useState } from 'react';
import { provisionTenant } from '@/app/actions/platformActions';
import { Loader2, Plus } from 'lucide-react';

export default function ProvisionTenantForm() {
  const [slug, setSlug] = useState('');
  const [name, setName] = useState('');
  const [ownerEmail, setOwnerEmail] = useState('');
  const [ownerPassword, setOwnerPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<{ slug: string } | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    setCreated(null);
    try {
      const result = await provisionTenant({ slug, name, ownerEmail, ownerPassword });
      if (result.success && result.data) {
        setCreated({ slug: result.data.slug });
        setSlug('');
        setName('');
        setOwnerEmail('');
        setOwnerPassword('');
      } else {
        setError(result.error ?? 'Provisioning failed');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'A connection or server error occurred.');
    }
    setLoading(false);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="provision-slug" className="block text-sm font-medium mb-1.5">
            Restaurant address
          </label>
          <input
            id="provision-slug"
            name="slug"
            required
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="spice-garden"
            className="w-full rounded-lg bg-black/40 border border-white/15 px-3 py-2 text-sm"
          />
          <p className="text-xs text-white/50 mt-1">
            Lowercase letters, numbers, and hyphens. Shown at /&lt;address&gt;.
          </p>
        </div>
        <div>
          <label htmlFor="provision-name" className="block text-sm font-medium mb-1.5">
            Restaurant name
          </label>
          <input
            id="provision-name"
            name="name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Spice Garden"
            className="w-full rounded-lg bg-black/40 border border-white/15 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label htmlFor="provision-owner-email" className="block text-sm font-medium mb-1.5">
            Owner email
          </label>
          <input
            id="provision-owner-email"
            name="ownerEmail"
            type="email"
            autoComplete="off"
            required
            value={ownerEmail}
            onChange={(e) => setOwnerEmail(e.target.value)}
            placeholder="owner@example.com"
            className="w-full rounded-lg bg-black/40 border border-white/15 px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label htmlFor="provision-owner-password" className="block text-sm font-medium mb-1.5">
            Owner password
          </label>
          <input
            id="provision-owner-password"
            name="ownerPassword"
            type="password"
            autoComplete="new-password"
            required
            value={ownerPassword}
            onChange={(e) => setOwnerPassword(e.target.value)}
            className="w-full rounded-lg bg-black/40 border border-white/15 px-3 py-2 text-sm"
          />
          <p className="text-xs text-white/50 mt-1">
            Existing owner emails keep their current password; the field is ignored for them.
          </p>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}

      {created && (
        <p role="status" className="text-sm text-emerald-400">
          Provisioned <span className="font-semibold">/{created.slug}</span>. The owner can sign in
          at /{created.slug}/admin/login.
        </p>
      )}

      <button
        type="submit"
        disabled={loading}
        className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-black hover:bg-emerald-400 disabled:opacity-60"
      >
        {loading ? (
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
        ) : (
          <Plus className="w-4 h-4" aria-hidden="true" />
        )}
        {loading ? 'Provisioning…' : 'Provision restaurant'}
      </button>
    </form>
  );
}
