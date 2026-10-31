'use client';

import { useEffect, useState } from 'react';
import { getDishRatingSummary } from '@/app/actions/ratingActions';
import type { DishRatingsMap } from '@/types/ratings';

export function useDishRatings(): DishRatingsMap {
  const [ratings, setRatings] = useState<DishRatingsMap>({});
  useEffect(() => {
    let cancelled = false;
    getDishRatingSummary().then((res) => {
      if (!cancelled && res.success && res.data) setRatings(res.data.ratings);
    });
    return () => { cancelled = true; };
  }, []);
  return ratings;
}
