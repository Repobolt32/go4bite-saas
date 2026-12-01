import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import SettlementsPage from '@/app/admin/settlements/page';

vi.mock('@/components/owner/RiderPayoutsPanel', () => ({
  default: () => <div>Current-week payouts panel</div>,
}));

vi.mock('@/components/owner/SettlementHistory', () => ({
  default: () => <div>Settlement history</div>,
}));

describe('SettlementsPage', () => {
  it('renders the current-week payout panel and the settlement history', () => {
    render(<SettlementsPage />);

    expect(screen.getByText('Current-week payouts panel')).toBeInTheDocument();
    expect(screen.getByText('Settlement history')).toBeInTheDocument();
  });
});
