import { redirect } from 'next/navigation';
import { verifyAdminSession } from '@/lib/auth';
import { getTenantSlugFromHeaders } from '@/lib/tenant';

export async function requireAdminSession(): Promise<void> {
  const auth = await verifyAdminSession();
  if (!auth.success || auth.session?.role !== 'admin') {
    // Preserve the tenant segment: the browser path is /<slug>/admin/... and a
    // root-relative redirect would drop the slug under the rewrite model.
    const slug = await getTenantSlugFromHeaders();
    redirect(slug ? `/${slug}/admin/login` : '/admin/login');
  }
}
