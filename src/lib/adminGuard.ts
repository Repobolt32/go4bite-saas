import { redirect } from 'next/navigation';
import { verifyAdminSession } from '@/lib/auth';

export async function requireAdminSession(): Promise<void> {
  const auth = await verifyAdminSession();
  if (!auth.success || auth.session?.role !== 'admin') {
    redirect('/admin/login');
  }
}
