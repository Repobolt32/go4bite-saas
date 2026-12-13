'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { platformLogout } from '@/app/actions/platformActions';
import { LogOut } from 'lucide-react';

export default function PlatformLogoutButton() {
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  const handleLogout = async () => {
    setLoading(true);
    await platformLogout();
    router.push('/platform/login');
  };

  return (
    <button
      type="button"
      onClick={handleLogout}
      disabled={loading}
      className="inline-flex items-center gap-2 rounded-lg border border-white/15 px-3 py-2 text-sm text-white/80 hover:bg-white/5 disabled:opacity-60"
    >
      <LogOut className="w-4 h-4" aria-hidden="true" />
      {loading ? 'Signing out…' : 'Sign out'}
    </button>
  );
}
