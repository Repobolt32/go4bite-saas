import type { Metadata } from 'next';
import { tenantDb } from '@/lib/tenantDb';
import { isRapidoDropEligible, verifyRapidoDropToken } from '@/lib/rapidoDropToken';
import RapidoDropActions from '@/components/RapidoDropActions';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Rapido Drop',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

const UNAVAILABLE_MESSAGE =
  'Link expired or no longer available — open the Rapido panel on the dashboard again.';

interface DropOrderRow {
  customer_name: string;
  customer_phone: string;
  delivery_address: string;
  lat: number | null;
  lng: number | null;
  order_status: string | null;
  rider_id: string | null;
  deleted_at: string | null;
}

function Unavailable() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 px-6 py-10">
      <p role="alert" className="max-w-sm text-center text-base font-medium text-slate-700">
        {UNAVAILABLE_MESSAGE}
      </p>
    </main>
  );
}

function formatLocation(lat: number | null, lng: number | null): string | null {
  if (lat === null || lng === null) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return `${lat}, ${lng}`;
}

export default async function RapidoDropPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;

  const verified = await verifyRapidoDropToken(token);
  if (!verified.valid) {
    return <Unavailable />;
  }

  const { data: orderRaw, error } = await tenantDb(verified.restaurantId)
    .select(
      'orders',
      'customer_name, customer_phone, delivery_address, lat, lng, order_status, rider_id, deleted_at',
    )
    .eq('id', verified.orderId)
    .maybeSingle();

  const order = orderRaw as DropOrderRow | null;
  if (error || !order || !isRapidoDropEligible(order)) {
    return <Unavailable />;
  }

  return (
    <main className="min-h-dvh bg-slate-50 px-4 py-6">
      <div className="mx-auto w-full max-w-md">
        <h1 className="text-xl font-bold text-slate-900">Rapido Drop</h1>
        <p className="mb-5 mt-1 text-sm text-slate-500">
          Copy the receiver details into Rapido Parcel.
        </p>
        <RapidoDropActions
          receiverName={order.customer_name}
          phone={order.customer_phone}
          address={order.delivery_address}
          location={formatLocation(order.lat, order.lng)}
        />
      </div>
    </main>
  );
}
