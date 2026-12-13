'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { platformLogin } from '@/app/actions/platformActions';
import { Loader2, Lock, ShieldCheck } from 'lucide-react';

export default function PlatformLoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const router = useRouter();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const result = await platformLogin(email, password);
      if (result.success) {
        router.push('/platform');
        return;
      }
      setError(result.error ?? 'Login failed');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'A connection or server error occurred.');
    }
    setLoading(false);
  };

  return (
    <main className="min-h-screen bg-[#0A0A0A] flex items-center justify-center p-6 text-white">
      <div className="w-full max-w-md">
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-14 h-14 rounded-2xl bg-white/5 border border-white/10 mb-4">
            <ShieldCheck className="w-7 h-7 text-emerald-400" aria-hidden="true" />
          </div>
          <h1 className="text-2xl font-semibold">Platform operator sign in</h1>
          <p className="text-sm text-white/60 mt-2">
            Operator access only. Restaurant admins sign in at their restaurant address.
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          className="bg-white/5 border border-white/10 rounded-2xl p-6 space-y-4"
        >
          <div>
            <label htmlFor="platform-email" className="block text-sm font-medium mb-1.5">
              Email
            </label>
            <input
              id="platform-email"
              name="email"
              type="email"
              autoComplete="username"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full rounded-lg bg-black/40 border border-white/15 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400/60"
            />
          </div>

          <div>
            <label htmlFor="platform-password" className="block text-sm font-medium mb-1.5">
              Password
            </label>
            <input
              id="platform-password"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg bg-black/40 border border-white/15 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-400/60"
            />
          </div>

          {error && (
            <p role="alert" className="text-sm text-red-400">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-black hover:bg-emerald-400 disabled:opacity-60"
          >
            {loading ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <Lock className="w-4 h-4" aria-hidden="true" />
            )}
            {loading ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </main>
  );
}
