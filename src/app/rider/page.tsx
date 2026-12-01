import { redirect } from 'next/navigation';
import { getRiderSession } from '@/app/actions/riderActions.server';

export const dynamic = 'force-dynamic';

export default async function RiderIndexPage() {
  const session = await getRiderSession();
  if (session.success && session.rider) {
    redirect('/rider/dashboard');
  }
  redirect('/rider/login');
}
