import { redirect } from 'next/navigation';
import { getPlatformSession } from '@/lib/auth';
import ProvisionTenantForm from '@/components/platform/ProvisionTenantForm';
import PlatformLogoutButton from '@/components/platform/PlatformLogoutButton';

export const dynamic = 'force-dynamic';

export default async function PlatformPage() {
  // Defense in depth: the proxy already gates /platform, but the page also
  // verifies the platform session against the live epoch before rendering.
  const session = await getPlatformSession();
  if (!session) {
    redirect('/platform/login');
  }

  return (
    <main className="min-h-screen bg-[#0A0A0A] text-white p-6 py-10">
      <div className="mx-auto w-full max-w-3xl space-y-8">
        <header className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs uppercase tracking-wide text-emerald-400">Platform operators</p>
            <h1 className="text-2xl font-semibold mt-1">Provision a restaurant</h1>
            <p className="text-sm text-white/60 mt-2">
              Creates the restaurant, its settings, an owner login, and a starter menu in one
              transaction.
            </p>
          </div>
          <PlatformLogoutButton />
        </header>

        <section className="bg-white/5 border border-white/10 rounded-2xl p-6">
          <ProvisionTenantForm />
        </section>
      </div>
    </main>
  );
}
