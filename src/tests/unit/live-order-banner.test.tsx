import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { OrderSummary } from '@/types/orders';

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/app/actions/trackActions', () => ({
  getOrdersByPhone: vi.fn(() => Promise.resolve([
    { id: 'order-1', friendly_id: '#GR-9001', order_status: 'out_for_delivery' } as OrderSummary,
  ])),
}));

import LiveOrderBanner from '@/components/LiveOrderBanner';
import { getOrdersByPhone } from '@/app/actions/trackActions';

const activeOrders = () => [
  { id: 'order-1', friendly_id: '#GR-9001', order_status: 'out_for_delivery' } as OrderSummary,
];

beforeEach(() => {
  localStorage.clear();
  vi.mocked(getOrdersByPhone).mockImplementation(() => Promise.resolve(activeOrders()));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('LiveOrderBanner tenant customer cache', () => {
  it('shows the banner when the tenant has a cached phone', async () => {
    localStorage.setItem('resto_customer_v1:tenant-a', JSON.stringify({
      name: 'A', phone: '9876500000', address: '', lat: null, lng: null, savedAt: Date.now(),
    }));

    render(<LiveOrderBanner tenantId="tenant-a" />);

    await waitFor(() => expect(screen.getByText(/Order in Progress/i)).toBeInTheDocument());
    expect(getOrdersByPhone).toHaveBeenCalledWith('9876500000');
  });

  it('ignores another tenant’s cached phone and legacy values', () => {
    const cached = JSON.stringify({
      name: 'A', phone: '9876500000', address: '', lat: null, lng: null, savedAt: Date.now(),
    });
    localStorage.setItem('resto_customer_v1:tenant-b', cached);
    localStorage.setItem('resto_customer_v1', cached);
    localStorage.setItem('customer_phone', '919999999999');

    render(<LiveOrderBanner tenantId="tenant-a" />);

    expect(getOrdersByPhone).not.toHaveBeenCalled();
    expect(screen.queryByText(/Order in Progress/i)).not.toBeInTheDocument();
  });

  it('renders nothing and does not fetch when no cache exists', () => {
    render(<LiveOrderBanner tenantId="tenant-a" />);

    expect(getOrdersByPhone).not.toHaveBeenCalled();
    expect(screen.queryByText(/Order in Progress/i)).not.toBeInTheDocument();
  });
});
