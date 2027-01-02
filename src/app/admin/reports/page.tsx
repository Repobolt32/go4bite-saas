import { Suspense } from 'react';
import { getDailyReport } from '@/app/actions/reportActions';
import ReportsClient from '@/components/admin/ReportsClient';

export const dynamic = 'force-dynamic';

interface AdminReportsPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

export default async function AdminReportsPage({ searchParams }: AdminReportsPageProps = {}) {
  const params = searchParams ? await searchParams : undefined;
  const rawStart = typeof params?.start === 'string' ? params.start.trim() : '';
  const rawEnd = typeof params?.end === 'string' ? params.end.trim() : '';
  const input = rawStart || rawEnd ? { start: rawStart || undefined, end: rawEnd || undefined } : undefined;
  const result = await getDailyReport(input);

  return (
    <div className="space-y-8">
      <Suspense fallback={null}>
        <ReportsClient
          initialData={result.success ? result.data : undefined}
          error={!result.success ? result.error : undefined}
        />
      </Suspense>
    </div>
  );
}
