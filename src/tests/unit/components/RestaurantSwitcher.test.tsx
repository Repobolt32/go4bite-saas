import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import RestaurantSwitcher from '@/components/admin/RestaurantSwitcher';

const navigation = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: navigation.push }),
}));

const actions = vi.hoisted(() => ({
  listAdminRestaurants: vi.fn(),
  switchAdminRestaurant: vi.fn(),
}));

vi.mock('@/app/actions/authActions', () => ({
  listAdminRestaurants: actions.listAdminRestaurants,
  switchAdminRestaurant: actions.switchAdminRestaurant,
}));

const TWO_RESTAURANTS = [
  { slug: 'pizza-place', name: 'Pizza Place', role: 'owner' as const },
  { slug: 'spice-garden', name: 'Spice Garden', role: 'owner' as const },
];

beforeEach(() => {
  vi.clearAllMocks();
  actions.listAdminRestaurants.mockResolvedValue({
    success: true,
    data: { restaurants: TWO_RESTAURANTS, currentSlug: 'spice-garden' },
  });
  actions.switchAdminRestaurant.mockResolvedValue({
    success: true,
    data: { slug: 'pizza-place' },
  });
});

describe('RestaurantSwitcher', () => {
  it('renders nothing for an owner with a single membership', async () => {
    actions.listAdminRestaurants.mockResolvedValue({
      success: true,
      data: {
        restaurants: [{ slug: 'spice-garden', name: 'Spice Garden', role: 'owner' }],
        currentSlug: 'spice-garden',
      },
    });

    render(<RestaurantSwitcher />);

    await waitFor(() => expect(actions.listAdminRestaurants).toHaveBeenCalled());
    expect(screen.queryByTestId('restaurant-switcher')).not.toBeInTheDocument();
  });

  it('renders every restaurant and preselects the current one for a multi-restaurant owner', async () => {
    render(<RestaurantSwitcher />);

    const select = (await screen.findByTestId('restaurant-switcher')) as HTMLSelectElement;
    const options = Array.from(select.options).map((option) => option.value);
    expect(options).toEqual(['pizza-place', 'spice-garden']);
    expect(select.value).toBe('spice-garden');
  });

  it('switches the session and lands on the target restaurant orders', async () => {
    render(<RestaurantSwitcher />);

    fireEvent.change(await screen.findByTestId('restaurant-switcher'), {
      target: { value: 'pizza-place' },
    });

    await waitFor(() =>
      expect(actions.switchAdminRestaurant).toHaveBeenCalledWith('pizza-place')
    );
    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith('/pizza-place/admin/orders')
    );
  });

  it('stays on the current restaurant when the switch is refused', async () => {
    actions.switchAdminRestaurant.mockResolvedValue({
      success: false,
      error: 'You do not have access to that restaurant',
    });

    render(<RestaurantSwitcher />);

    const select = (await screen.findByTestId('restaurant-switcher')) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'pizza-place' } });

    await waitFor(() =>
      expect(actions.switchAdminRestaurant).toHaveBeenCalledWith('pizza-place')
    );
    expect(navigation.push).not.toHaveBeenCalled();
    // The controlled select snaps back to the still-active restaurant.
    await waitFor(() => expect(select.value).toBe('spice-garden'));
  });
});
