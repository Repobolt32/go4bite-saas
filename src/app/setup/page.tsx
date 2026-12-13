import { notFound } from 'next/navigation';

export const dynamic = 'force-dynamic';

/**
 * S4-06: the legacy setup-token page is retired. Every request returns 404;
 * provisioning now happens on the platform-operator surface at /platform.
 */
export default function SetupPage() {
  notFound();
}
