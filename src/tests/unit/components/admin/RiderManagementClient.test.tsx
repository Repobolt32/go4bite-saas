import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: vi.fn() }),
}));

vi.mock('@/app/actions/riderManagementActions', () => ({
  createRider: vi.fn(),
  toggleRiderStatus: vi.fn(),
  resetRiderPassword: vi.fn(),
}));

import RiderManagementClient from '@/components/admin/RiderManagementClient';

const RIDER = {
  id: 'rider-1',
  name: 'Ravi',
  phone: '9876543210',
  username: 'ravi',
  is_active: true,
  total_deliveries: 3,
  total_earnings: 240,
  created_at: '2026-01-01T00:00:00Z',
};

describe('RiderManagementClient password hints', () => {
  it('add-rider password placeholder states the real 8-character minimum', () => {
    render(<RiderManagementClient initialRiders={[]} />);

    fireEvent.click(screen.getByRole('button', { name: /add new rider/i }));

    expect(screen.getByPlaceholderText(/min 8 characters/i)).toBeInTheDocument();
  });

  it('reset-password placeholder states the real 8-character minimum', () => {
    render(<RiderManagementClient initialRiders={[RIDER]} />);

    fireEvent.click(screen.getByTitle('Reset Password'));

    expect(screen.getByPlaceholderText(/min 8 characters/i)).toBeInTheDocument();
  });
});
