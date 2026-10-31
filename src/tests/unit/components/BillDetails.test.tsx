import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import BillDetails from '@/components/BillDetails';

describe('BillDetails', () => {
  it('renders summary total and tax rows when taxEnabled is true', () => {
    render(
      <BillDetails
        itemsSubtotal={479}
        discountAmount={0}
        deliveryFee={20}
        totalAmount={522.95}
        taxEnabled={true}
        gstRate={5}
      />
    );

    expect(screen.getByTestId('bill-details')).toBeInTheDocument();
    expect(screen.getByText('Bill Details')).toBeInTheDocument();
    expect(screen.getByText('Sub Total')).toBeInTheDocument();
    expect(screen.getByText('GST (5%)')).toBeInTheDocument();
    expect(screen.getByText('₹23.95')).toBeInTheDocument();
    expect(screen.getByText('Delivery Fee')).toBeInTheDocument();
    expect(screen.getByText('GST is added at checkout')).toBeInTheDocument();
    expect(screen.queryByText('Prices include GST')).toBeNull();
    expect(screen.getByText('GRAND TOTAL')).toBeInTheDocument();
    expect(screen.getAllByText('₹522.95').length).toBeGreaterThanOrEqual(1);
  });

  it('omits tax rows and microcopy when taxEnabled is false', () => {
    render(
      <BillDetails
        itemsSubtotal={479}
        discountAmount={0}
        deliveryFee={20}
        totalAmount={499}
        taxEnabled={false}
        gstRate={5}
      />
    );

    expect(screen.queryByText(/GST/)).toBeNull();
    expect(screen.queryByText('Prices include GST')).toBeNull();
    expect(screen.queryByText('GST is added at checkout')).toBeNull();
    expect(screen.getByText('Sub Total')).toBeInTheDocument();
    expect(screen.getByText('GRAND TOTAL')).toBeInTheDocument();
    expect(screen.getAllByText('₹499.00').length).toBeGreaterThanOrEqual(1);
  });

  it('renders discount row when discountAmount > 0', () => {
    render(
      <BillDetails
        itemsSubtotal={399}
        discountAmount={49}
        deliveryFee={20}
        totalAmount={387.5}
        taxEnabled={true}
        gstRate={5}
      />
    );

    expect(screen.getByText('Discount')).toBeInTheDocument();
    expect(screen.getByText('-₹49.00')).toBeInTheDocument();
    expect(screen.getByText('GST (5%)')).toBeInTheDocument();
    expect(screen.getByText('₹17.50')).toBeInTheDocument();
    expect(screen.getAllByText('₹387.50').length).toBeGreaterThanOrEqual(1);
  });
});
