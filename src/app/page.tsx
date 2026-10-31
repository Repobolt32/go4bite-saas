import { Suspense } from 'react';
import HomeClient from '@/components/HomeClient';
import HomeSkeleton from '@/components/HomeSkeleton';
import { getHomeMenuData } from '@/lib/homeMenu';

export const dynamic = 'force-dynamic';

async function HomeData() {
  const initial = await getHomeMenuData();
  return <HomeClient initial={initial} />;
}

export default function Page() {
  return (
    <Suspense fallback={<HomeSkeleton />}>
      <HomeData />
    </Suspense>
  );
}
