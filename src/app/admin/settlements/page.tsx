import RiderPayoutsPanel from '@/components/owner/RiderPayoutsPanel';
import SettlementHistory from '@/components/owner/SettlementHistory';
import { restaurant } from '../../../../config/restaurant';

export const metadata = {
  title: `Settlements | ${restaurant.name} Admin`,
};

export const dynamic = 'force-dynamic';

export default function SettlementsPage() {
  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      <div className="mb-8">
        <h1 className="font-heading text-3xl font-bold tracking-tight text-slate-900">Rider Settlements</h1>
        <p className="text-sm text-slate-400 font-bold mt-1">Settle this week&apos;s payouts and review past settlements.</p>
      </div>
      <div className="space-y-8">
        <RiderPayoutsPanel />
        <SettlementHistory />
      </div>
    </div>
  );
}
