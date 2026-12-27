import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import DeliveryConfirmationModal from './DeliveryConfirmationModal';

vi.mock('framer-motion', () => ({
  motion: { div: 'div', button: 'button', h3: 'h3' },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

const mockOrder = {
  id: 'order-123456',
  friendly_id: '9999',
  customer_name: 'Jane Doe',
  delivery_address: 'Flat 101, Sky Heights, Gachibowli',
  distance_km: 4.8,
  rider_earning: 60,
};

describe('DeliveryConfirmationModal', () => {
  it('should render all details when open', () => {
    render(
      <DeliveryConfirmationModal
        order={mockOrder}
        isOpen={true}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />
    );

    expect(screen.getByText('Confirm Delivery')).toBeInTheDocument();
    expect(screen.getByText('#9999')).toBeInTheDocument();
    expect(screen.getByText('Jane Doe')).toBeInTheDocument();
    expect(screen.getByText('Flat 101, Sky Heights, Gachibowli')).toBeInTheDocument();
    expect(screen.getByText('4.8 km')).toBeInTheDocument();
    expect(screen.getByText('₹60')).toBeInTheDocument();
  });

  it('falls back to tenant payoutConfig when rider_earning is null', () => {
    render(
      <DeliveryConfirmationModal
        order={{ ...mockOrder, distance_km: 3, rider_earning: null }}
        payoutConfig={{ perKmRate: 15 }}
        isOpen={true}
        onClose={vi.fn()}
        onConfirm={vi.fn()}
      />
    );

    expect(screen.getByText('₹45')).toBeInTheDocument();
  });

  it('should call onClose when Cancel is clicked', () => {
    const onClose = vi.fn();
    render(
      <DeliveryConfirmationModal
        order={mockOrder}
        isOpen={true}
        onClose={onClose}
        onConfirm={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('should call onClose when close X button is clicked', () => {
    const onClose = vi.fn();
    render(
      <DeliveryConfirmationModal
        order={mockOrder}
        isOpen={true}
        onClose={onClose}
        onConfirm={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('should trigger onConfirm and close on success', async () => {
    const onConfirm = vi.fn().mockResolvedValue({ success: true });
    const onClose = vi.fn();
    render(
      <DeliveryConfirmationModal
        order={mockOrder}
        isOpen={true}
        onClose={onClose}
        onConfirm={onConfirm}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Yes, Delivered' }));
    expect(onConfirm).toHaveBeenCalledOnce();
    await waitFor(() => {
      expect(onClose).toHaveBeenCalledOnce();
    });
  });

  it('should render error message and keep modal open on confirm failure', async () => {
    const onConfirm = vi.fn().mockResolvedValue({ success: false, error: 'Database Timeout' });
    const onClose = vi.fn();
    render(
      <DeliveryConfirmationModal
        order={mockOrder}
        isOpen={true}
        onClose={onClose}
        onConfirm={onConfirm}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Yes, Delivered' }));
    expect(onConfirm).toHaveBeenCalledOnce();

    // Verify error banner appears
    const errorBanner = await screen.findByText('Database Timeout');
    expect(errorBanner).toBeInTheDocument();
    // Verify modal is not closed
    expect(onClose).not.toHaveBeenCalled();

    // Verify confirm button is re-enabled to allow retry
    const confirmBtn = screen.getByRole('button', { name: 'Yes, Delivered' });
    expect(confirmBtn).not.toHaveAttribute('disabled');
  });

  it('should prevent double-confirmations while loading', async () => {
    let resolveConfirm: (value: { success: boolean }) => void = () => {};
    const confirmPromise = new Promise<{ success: boolean }>((resolve) => {
      resolveConfirm = resolve;
    });
    const onConfirm = vi.fn().mockReturnValue(confirmPromise);

    render(
      <DeliveryConfirmationModal
        order={mockOrder}
        isOpen={true}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />
    );

    const confirmBtn = screen.getByRole('button', { name: 'Yes, Delivered' });
    
    // Tap confirm first time
    fireEvent.click(confirmBtn);
    expect(onConfirm).toHaveBeenCalledOnce();

    // Tap confirm second time immediately
    fireEvent.click(confirmBtn);
    expect(onConfirm).toHaveBeenCalledOnce(); // Still 1 because it's loading/disabled

    // Resolve the loading state
    resolveConfirm({ success: true });
  });

  it('should handle exception/rejection in onConfirm gracefully', async () => {
    const onConfirm = vi.fn().mockRejectedValue(new Error('Network offline'));
    render(
      <DeliveryConfirmationModal
        order={mockOrder}
        isOpen={true}
        onClose={vi.fn()}
        onConfirm={onConfirm}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Yes, Delivered' }));
    const errorBanner = await screen.findByText(/network or server error/i);
    expect(errorBanner).toBeInTheDocument();
  });

  describe('delivery handover code input', () => {
    const codeRequiredOrder = { ...mockOrder, delivery_code_required: true };

    it('renders an accessible numeric 6-digit input when delivery_code_required is true and passes the code to onConfirm', async () => {
      const onConfirm = vi.fn().mockResolvedValue({ success: true });
      const onClose = vi.fn();

      render(
        <DeliveryConfirmationModal
          order={codeRequiredOrder}
          isOpen={true}
          onClose={onClose}
          onConfirm={onConfirm}
        />
      );

      const input = screen.getByLabelText(/customer delivery code/i) as HTMLInputElement;
      expect(input).toHaveAttribute('inputmode', 'numeric');
      expect(input).toHaveAttribute('autocomplete', 'one-time-code');
      expect(input).toHaveAttribute('maxlength', '6');

      fireEvent.change(input, { target: { value: '24a68b109' } });
      expect(input.value).toBe('246810');

      fireEvent.click(screen.getByRole('button', { name: 'Yes, Delivered' }));
      expect(onConfirm).toHaveBeenCalledWith('246810');
      await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    });

    it('stays open and shows server attempt error on wrong code without touching storage', async () => {
      localStorage.clear();
      sessionStorage.clear();
      const setLocalSpy = vi.spyOn(localStorage, 'setItem');
      const setSessionSpy = vi.spyOn(sessionStorage, 'setItem');
      const onConfirm = vi.fn().mockResolvedValue({
        success: false,
        error: 'Incorrect delivery code. 4 attempts remaining.',
      });
      const onClose = vi.fn();

      render(
        <DeliveryConfirmationModal
          order={codeRequiredOrder}
          isOpen={true}
          onClose={onClose}
          onConfirm={onConfirm}
        />
      );

      const input = screen.getByLabelText(/customer delivery code/i);
      fireEvent.change(input, { target: { value: '999999' } });
      fireEvent.click(screen.getByRole('button', { name: 'Yes, Delivered' }));

      expect(await screen.findByText(/4 attempts remaining/i)).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
      expect(setLocalSpy).not.toHaveBeenCalled();
      expect(setSessionSpy).not.toHaveBeenCalled();
      setLocalSpy.mockRestore();
      setSessionSpy.mockRestore();
    });

    it('refuses submission with fewer than 6 digits before calling onConfirm', () => {
      const onConfirm = vi.fn().mockResolvedValue({ success: true });
      render(
        <DeliveryConfirmationModal
          order={codeRequiredOrder}
          isOpen={true}
          onClose={vi.fn()}
          onConfirm={onConfirm}
        />
      );

      fireEvent.change(screen.getByLabelText(/customer delivery code/i), { target: { value: '123' } });
      fireEvent.click(screen.getByRole('button', { name: 'Yes, Delivered' }));

      expect(onConfirm).not.toHaveBeenCalled();
      expect(screen.getByText(/6-digit delivery code/i)).toBeInTheDocument();
    });

    it('does not render the code input when delivery_code_required is false', () => {
      render(
        <DeliveryConfirmationModal
          order={{ ...mockOrder, delivery_code_required: false }}
          isOpen={true}
          onClose={vi.fn()}
          onConfirm={vi.fn()}
        />
      );
      expect(screen.queryByLabelText(/customer delivery code/i)).not.toBeInTheDocument();
    });
  });
});
