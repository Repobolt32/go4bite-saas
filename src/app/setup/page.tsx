import { notFound } from 'next/navigation';
import { setupEnvAllowed } from '@/lib/setupGate';
import OnboardingForm from '@/components/setup/OnboardingForm';

export const dynamic = 'force-dynamic';

export default function SetupPage() {
  if (!setupEnvAllowed()) notFound();
  return (
    <main className="min-h-screen bg-store-bg text-store-ink p-6 py-12">
      <OnboardingForm apiKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY} />
    </main>
  );
}
