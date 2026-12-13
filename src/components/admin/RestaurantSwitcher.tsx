'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { listAdminRestaurants, switchAdminRestaurant } from '@/app/actions/authActions';

interface RestaurantOption {
  slug: string;
  name: string;
  role: 'owner' | 'staff';
}

/**
 * S4-03: lets an account that belongs to more than one restaurant re-scope its
 * session without logging out. Hidden entirely for single-restaurant accounts.
 */
export default function RestaurantSwitcher() {
  const router = useRouter();
  const [restaurants, setRestaurants] = useState<RestaurantOption[]>([]);
  const [currentSlug, setCurrentSlug] = useState('');
  const [switching, setSwitching] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    (async () => {
      try {
        const result = await listAdminRestaurants();
        if (!mountedRef.current) return;
        if (result.success && result.data) {
          setRestaurants(result.data.restaurants);
          setCurrentSlug(result.data.currentSlug);
        }
      } catch {
        // Leave the switcher hidden; the dashboard itself is unaffected.
      }
    })();
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // An account with a single membership never sees the switcher.
  if (restaurants.length <= 1) return null;

  const handleChange = async (event: React.ChangeEvent<HTMLSelectElement>) => {
    const target = event.target.value;
    if (!target || target === currentSlug || switching) return;

    setSwitching(true);
    try {
      const result = await switchAdminRestaurant(target);
      if (result.success && result.data) {
        // The session now belongs to the target restaurant; land on its orders.
        router.push(`/${result.data.slug}/admin/orders`);
        return;
      }
      // Failure leaves the current session untouched; the controlled value
      // snaps back to the restaurant that is still active.
    } finally {
      setSwitching(false);
    }
  };

  return (
    <div className="flex items-center gap-2 px-3 py-2 bg-slate-50 border border-slate-100 rounded-xl">
      <label htmlFor="restaurant-switcher" className="sr-only">
        Switch restaurant
      </label>
      <select
        id="restaurant-switcher"
        data-testid="restaurant-switcher"
        aria-label="Switch restaurant"
        value={currentSlug}
        onChange={handleChange}
        disabled={switching}
        className="bg-transparent text-sm font-bold text-slate-800 focus:outline-none max-w-[10rem] truncate"
      >
        {restaurants.map((restaurant) => (
          <option key={restaurant.slug} value={restaurant.slug}>
            {restaurant.name}
          </option>
        ))}
      </select>
    </div>
  );
}
