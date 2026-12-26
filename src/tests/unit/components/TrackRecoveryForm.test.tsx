import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';

const mockRefresh = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: mockRefresh,
  }),
}));

const mockRequestRecoveryOtp = vi.fn();
const mockVerifyRecoveryOtp = vi.fn();
vi.mock('@/app/actions/recoveryActions', () => ({
  requestRecoveryOtp: (...args: unknown[]) => mockRequestRecoveryOtp(...args),
  verifyRecoveryOtp: (...args: unknown[]) => mockVerifyRecoveryOtp(...args),
}));

import TrackRecoveryForm from '@/components/track/TrackRecoveryForm';

const CUSTOMER_CACHE_KEY = 'resto_customer_v1:tenant-a';

const AUTH_LEAK_RE = /unauthorized|session|cookie|jwt|token|login|missing|\bsms\b/i;

function seedCustomerCache(phone: string) {
  localStorage.setItem(
    CUSTOMER_CACHE_KEY,
    JSON.stringify({
      name: 'Test Customer',
      phone,
      address: '123 Main St',
      lat: null,
      lng: null,
      savedAt: Date.now(),
    })
  );
}

describe('TrackRecoveryForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('VC-S7: flag off (enabled=false / omitted)', () => {
    it('renders static guidance with zero inputs, buttons, or forms when prop is omitted', () => {
      const { container } = render(<TrackRecoveryForm tenantId="tenant-a" />);

      expect(screen.getByText(/can't see your order\?/i)).toBeInTheDocument();
      expect(screen.getByText(/device you ordered from/i)).toBeInTheDocument();
      expect(screen.getByText(/call the restaurant/i)).toBeInTheDocument();
      expect(container.querySelectorAll('input')).toHaveLength(0);
      expect(container.querySelectorAll('button')).toHaveLength(0);
      expect(container.querySelector('form')).toBeNull();
      expect(container.textContent).not.toMatch(AUTH_LEAK_RE);
    });

    it('renders static guidance with zero inputs, buttons, or forms when enabled={false}', () => {
      const { container } = render(<TrackRecoveryForm tenantId="tenant-a" enabled={false} suggestedPhone="9123456789" />);

      expect(screen.getByText(/device you ordered from/i)).toBeInTheDocument();
      expect(container.querySelectorAll('input')).toHaveLength(0);
      expect(container.querySelectorAll('button')).toHaveLength(0);
      expect(container.querySelector('form')).toBeNull();
    });
  });

  describe('VC-S3: flag on (enabled=true) idle -> phone step', () => {
    it('shows "Can\'t see your order?" and "Find my orders" button with zero inputs on idle', () => {
      const { container } = render(<TrackRecoveryForm tenantId="tenant-a" enabled />);

      expect(screen.getByText(/can't see your order\?/i)).toBeInTheDocument();
      const findBtn = screen.getByRole('button', { name: /find my orders/i });
      expect(findBtn).toHaveAttribute('type', 'button');
      expect(container.querySelectorAll('input')).toHaveLength(0);
      expect(container.querySelector('form')).toBeNull();
      expect(mockRequestRecoveryOtp).not.toHaveBeenCalled();
      expect(container.textContent).not.toMatch(AUTH_LEAK_RE);
    });

    it('leaves the phone blank for a tenant without a cache', () => {
      seedCustomerCache('9123456789');
      localStorage.setItem('customer_phone', '9876543210');

      render(<TrackRecoveryForm tenantId="tenant-b" enabled />);
      fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));

      expect(screen.getByLabelText(/phone number/i)).toHaveValue('');
    });

    it('clicking "Find my orders" reveals tel input prefilled from localStorage cache, WhatsApp notice, and send button without auto-sending', () => {
      seedCustomerCache('9123456789');

      const { container } = render(<TrackRecoveryForm tenantId="tenant-a" enabled />);
      fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));

      const phoneInput = screen.getByLabelText(/phone number/i) as HTMLInputElement;
      expect(phoneInput).toHaveAttribute('type', 'tel');
      expect(phoneInput).toHaveAttribute('inputMode', 'tel');
      expect(phoneInput.value).toBe('9123456789');

      expect(screen.getByText("We'll send a 6-digit code on WhatsApp.")).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /send code on whatsapp/i })).toBeInTheDocument();
      expect(mockRequestRecoveryOtp).not.toHaveBeenCalled();
      expect(container.textContent).not.toMatch(AUTH_LEAK_RE);
    });

    it('prefers suggestedPhone over localStorage cache when provided', () => {
      seedCustomerCache('9111111111');

      render(<TrackRecoveryForm tenantId="tenant-a" enabled suggestedPhone="9876500000" />);
      fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));

      const phoneInput = screen.getByLabelText(/phone number/i) as HTMLInputElement;
      expect(phoneInput.value).toBe('9876500000');
    });
  });

  describe('Phone submission & code step transition', () => {
    it('stays on phone step and shows generic error when requestRecoveryOtp fails', async () => {
      mockRequestRecoveryOtp.mockResolvedValue({
        success: false,
        error: "Couldn't send a WhatsApp code. Try again or call the restaurant.",
      });

      const { container } = render(<TrackRecoveryForm tenantId="tenant-a" enabled />);
      fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));

      const phoneInput = screen.getByLabelText(/phone number/i);
      fireEvent.change(phoneInput, { target: { value: '9123456789' } });
      fireEvent.click(screen.getByRole('button', { name: /send code on whatsapp/i }));

      await waitFor(() => {
        expect(mockRequestRecoveryOtp).toHaveBeenCalledTimes(1);
        expect(mockRequestRecoveryOtp).toHaveBeenCalledWith('9123456789');
      });

      expect(await screen.findByRole('alert')).toHaveTextContent(
        /couldn't send a whatsapp code/i
      );
      expect(screen.getByLabelText(/phone number/i)).toBeInTheDocument();
      expect(screen.queryByLabelText(/6-digit/i)).toBeNull();
      expect(container.textContent).not.toMatch(AUTH_LEAK_RE);
    });

    it('advances to code step on success and does NOT auto-submit when 6 digits are typed', async () => {
      mockRequestRecoveryOtp.mockResolvedValue({ success: true });

      const { container } = render(<TrackRecoveryForm tenantId="tenant-a" enabled />);
      fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));

      fireEvent.change(screen.getByLabelText(/phone number/i), {
        target: { value: '9123456789' },
      });
      fireEvent.click(screen.getByRole('button', { name: /send code on whatsapp/i }));

      const codeInput = await screen.findByLabelText(/6-digit/i);
      expect(codeInput).toHaveAttribute('inputMode', 'numeric');
      expect(codeInput).toHaveAttribute('autoComplete', 'one-time-code');
      expect(codeInput).toHaveAttribute('maxLength', '6');

      fireEvent.change(codeInput, { target: { value: '123456' } });
      expect(mockVerifyRecoveryOtp).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: /verify/i })).toBeInTheDocument();
      expect(container.textContent).not.toMatch(AUTH_LEAK_RE);
    });
  });

  describe('Resend cooldown & change number', () => {
    it('disables resend button for 60s, re-enables at 60s, and calls requestRecoveryOtp on click while clearing stale code', async () => {
      vi.useFakeTimers();
      mockRequestRecoveryOtp.mockResolvedValue({ success: true });

      render(<TrackRecoveryForm tenantId="tenant-a" enabled />);
      fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));

      fireEvent.change(screen.getByLabelText(/phone number/i), {
        target: { value: '9123456789' },
      });

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: /send code on whatsapp/i }));
      });

      const codeInput = screen.getByLabelText(/6-digit/i) as HTMLInputElement;
      fireEvent.change(codeInput, { target: { value: '999999' } });
      expect(codeInput.value).toBe('999999');

      const resendBtn = screen.getByRole('button', { name: /resend code/i });
      expect(resendBtn).toBeDisabled();
      expect(resendBtn).toHaveTextContent(/60s/);

      await act(async () => {
        vi.advanceTimersByTime(59_000);
      });
      expect(screen.getByRole('button', { name: /resend code/i })).toBeDisabled();
      expect(screen.getByRole('button', { name: /resend code/i })).toHaveTextContent(/1s/);

      await act(async () => {
        vi.advanceTimersByTime(1_000);
      });
      const enabledResendBtn = screen.getByRole('button', { name: /resend code/i });
      expect(enabledResendBtn).toBeEnabled();
      expect(enabledResendBtn).toHaveTextContent(/^Resend code$/);

      await act(async () => {
        fireEvent.click(enabledResendBtn);
      });

      expect(mockRequestRecoveryOtp).toHaveBeenCalledTimes(2);
      expect(mockRequestRecoveryOtp).toHaveBeenLastCalledWith('9123456789');
      expect((screen.getByLabelText(/6-digit/i) as HTMLInputElement).value).toBe('');
      expect(screen.getByRole('button', { name: /resend code/i })).toBeDisabled();
      expect(screen.getByRole('button', { name: /resend code/i })).toHaveTextContent(/60s/);
    });

    it('returns to phone step when clicking "Change number", clears code and error, and keeps code empty on re-submit', async () => {
      mockRequestRecoveryOtp.mockResolvedValue({ success: true });
      mockVerifyRecoveryOtp.mockResolvedValue({
        success: false,
        error: 'Invalid or expired code.',
      });

      render(<TrackRecoveryForm tenantId="tenant-a" enabled />);
      fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));
      fireEvent.change(screen.getByLabelText(/phone number/i), {
        target: { value: '9123456789' },
      });
      fireEvent.click(screen.getByRole('button', { name: /send code on whatsapp/i }));

      const codeInput = await screen.findByLabelText(/6-digit/i);
      fireEvent.change(codeInput, { target: { value: '000000' } });
      fireEvent.click(screen.getByRole('button', { name: /verify/i }));

      expect(await screen.findByRole('alert')).toHaveTextContent(/invalid or expired code/i);

      fireEvent.click(screen.getByRole('button', { name: /change number/i }));
      expect(screen.getByLabelText(/phone number/i)).toBeInTheDocument();
      expect(screen.queryByRole('alert')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: /send code on whatsapp/i }));
      const nextCodeInput = (await screen.findByLabelText(/6-digit/i)) as HTMLInputElement;
      expect(nextCodeInput.value).toBe('');
    });

    it('disables "Change number" and ignores clicks while verifyRecoveryOtp is pending', async () => {
      mockRequestRecoveryOtp.mockResolvedValue({ success: true });
      let resolveVerify!: (value: { success: boolean; error?: string }) => void;
      mockVerifyRecoveryOtp.mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveVerify = resolve;
          })
      );

      render(<TrackRecoveryForm tenantId="tenant-a" enabled />);
      fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));
      fireEvent.change(screen.getByLabelText(/phone number/i), {
        target: { value: '9123456789' },
      });
      fireEvent.click(screen.getByRole('button', { name: /send code on whatsapp/i }));

      const codeInput = await screen.findByLabelText(/6-digit/i);
      fireEvent.change(codeInput, { target: { value: '123456' } });
      fireEvent.click(screen.getByRole('button', { name: /verify/i }));

      const changeBtn = screen.getByRole('button', { name: /change number/i });
      expect(changeBtn).toBeDisabled();
      fireEvent.click(changeBtn);
      expect(screen.getByLabelText(/6-digit/i)).toBeInTheDocument();
      expect(screen.queryByLabelText(/phone number/i)).toBeNull();

      await act(async () => {
        resolveVerify({ success: false, error: 'Invalid or expired code.' });
      });

      expect(screen.getByRole('button', { name: /change number/i })).toBeEnabled();
    });
  });

  describe('VC-S1: verification outcomes', () => {
    it('calls router.refresh() when verifyRecoveryOtp returns orders', async () => {
      mockRequestRecoveryOtp.mockResolvedValue({ success: true });
      mockVerifyRecoveryOtp.mockResolvedValue({
        success: true,
        data: [
          {
            id: 'ord-1',
            friendly_id: 'GO-1001',
            order_status: 'preparing',
            total_amount: 450,
            created_at: '2026-12-01T10:00:00Z',
            items: [{ name: 'Paneer', quantity: 1 }],
          },
        ],
      });

      render(<TrackRecoveryForm tenantId="tenant-a" enabled />);
      fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));
      fireEvent.change(screen.getByLabelText(/phone number/i), {
        target: { value: '9123456789' },
      });
      fireEvent.click(screen.getByRole('button', { name: /send code on whatsapp/i }));

      const codeInput = await screen.findByLabelText(/6-digit/i);
      fireEvent.change(codeInput, { target: { value: '123456' } });
      fireEvent.click(screen.getByRole('button', { name: /verify/i }));

      await waitFor(() => {
        expect(mockVerifyRecoveryOtp).toHaveBeenCalledWith('9123456789', '123456');
        expect(mockRefresh).toHaveBeenCalledTimes(1);
      });
    });

    it('shows "No orders found for this number." without calling router.refresh() when data is empty', async () => {
      mockRequestRecoveryOtp.mockResolvedValue({ success: true });
      mockVerifyRecoveryOtp.mockResolvedValue({ success: true, data: [] });

      const { container } = render(<TrackRecoveryForm tenantId="tenant-a" enabled />);
      fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));
      fireEvent.change(screen.getByLabelText(/phone number/i), {
        target: { value: '9123456789' },
      });
      fireEvent.click(screen.getByRole('button', { name: /send code on whatsapp/i }));

      const codeInput = await screen.findByLabelText(/6-digit/i);
      fireEvent.change(codeInput, { target: { value: '123456' } });
      fireEvent.click(screen.getByRole('button', { name: /verify/i }));

      expect(await screen.findByText('No orders found for this number.')).toBeInTheDocument();
      expect(mockRefresh).not.toHaveBeenCalled();
      expect(container.textContent).not.toMatch(/GO-/);
      expect(container.textContent).not.toMatch(AUTH_LEAK_RE);
    });

    it('shows generic error and renders no order data when verifyRecoveryOtp fails', async () => {
      mockRequestRecoveryOtp.mockResolvedValue({ success: true });
      mockVerifyRecoveryOtp.mockResolvedValue({
        success: false,
        error: 'Invalid or expired code.',
      });

      const { container } = render(<TrackRecoveryForm tenantId="tenant-a" enabled />);
      fireEvent.click(screen.getByRole('button', { name: /find my orders/i }));
      fireEvent.change(screen.getByLabelText(/phone number/i), {
        target: { value: '9123456789' },
      });
      fireEvent.click(screen.getByRole('button', { name: /send code on whatsapp/i }));

      const codeInput = await screen.findByLabelText(/6-digit/i);
      fireEvent.change(codeInput, { target: { value: '654321' } });
      fireEvent.click(screen.getByRole('button', { name: /verify/i }));

      expect(await screen.findByRole('alert')).toHaveTextContent('Invalid or expired code.');
      expect(mockRefresh).not.toHaveBeenCalled();
      expect(container.textContent).not.toMatch(/GO-|preparing|delivered/i);
      expect(container.textContent).not.toMatch(AUTH_LEAK_RE);
    });
  });
});
