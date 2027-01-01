import { render, screen, act, cleanup } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@/app/actions/returnOtpActions', () => ({
  getOrderReturnOtp: vi.fn(),
}));

import ReturnOtpPanel from '@/components/owner/ReturnOtpPanel';
import { getOrderReturnOtp } from '@/app/actions/returnOtpActions';

const ORDER_ID = '11111111-1111-4111-8111-111111111111';
const BASE_NOW = new Date('2027-01-01T10:00:00.000Z').getTime();

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(BASE_NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ReturnOtpPanel', () => {
  it('renders the Return Code with countdown and attempts', async () => {
    vi.mocked(getOrderReturnOtp).mockResolvedValue({
      success: true,
      data: { otp: '123456', expiresAt: new Date(BASE_NOW + 10_000).toISOString(), attempts: 2, lockedUntil: null },
    } as never);

    await act(async () => {
      render(<ReturnOtpPanel orderId={ORDER_ID} />);
      await Promise.resolve();
    });
    await flush();

    expect(getOrderReturnOtp).toHaveBeenCalledWith(ORDER_ID);
    expect(screen.getByTestId('return-otp-panel').textContent).toContain('Return Code:');
    expect(screen.getByTestId('return-otp-code').textContent).toBe('123456');
    expect(screen.getByTestId('return-otp-panel').textContent).toContain('10s');
    expect(screen.getByText('Wrong attempts: 2')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(screen.getByTestId('return-otp-panel').textContent).toContain('9s');
  });

  it('renders nothing when no OTP is available or the action fails', async () => {
    vi.mocked(getOrderReturnOtp).mockResolvedValueOnce({
      success: true,
      data: { otp: null, expiresAt: null, attempts: 0, lockedUntil: null },
    } as never);
    const { container } = render(<ReturnOtpPanel orderId={ORDER_ID} />);
    await flush();
    expect(container.firstChild).toBeNull();

    cleanup();
    vi.mocked(getOrderReturnOtp).mockResolvedValueOnce({
      success: false,
      error: 'nope',
    } as never);
    const second = render(<ReturnOtpPanel orderId={ORDER_ID} />);
    await flush();
    expect(second.container.firstChild).toBeNull();
  });

  it('polls every 5 seconds and replaces the code', async () => {
    vi.mocked(getOrderReturnOtp)
      .mockResolvedValueOnce({
        success: true,
        data: { otp: '111111', expiresAt: new Date(BASE_NOW + 60_000).toISOString(), attempts: 0, lockedUntil: null },
      } as never)
      .mockResolvedValue({
        success: true,
        data: { otp: '222222', expiresAt: new Date(BASE_NOW + 120_000).toISOString(), attempts: 1, lockedUntil: null },
      } as never);

    render(<ReturnOtpPanel orderId={ORDER_ID} />);
    await flush();
    expect(screen.getByTestId('return-otp-code').textContent).toBe('111111');
    expect(screen.getByTestId('return-otp-panel').textContent).not.toContain('Wrong attempts');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    await flush();
    expect(getOrderReturnOtp).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('return-otp-code').textContent).toBe('222222');
    expect(screen.getByText('Wrong attempts: 1')).toBeTruthy();
  });

  it('refetches when the code expires', async () => {
    vi.mocked(getOrderReturnOtp)
      .mockResolvedValueOnce({
        success: true,
        data: { otp: '111111', expiresAt: new Date(BASE_NOW + 1000).toISOString(), attempts: 0, lockedUntil: null },
      } as never)
      .mockResolvedValue({
        success: true,
        data: { otp: '333333', expiresAt: new Date(BASE_NOW + 60_000).toISOString(), attempts: 0, lockedUntil: null },
      } as never);

    render(<ReturnOtpPanel orderId={ORDER_ID} />);
    await flush();
    expect(screen.getByTestId('return-otp-code').textContent).toBe('111111');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await flush();
    expect(getOrderReturnOtp).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('return-otp-code').textContent).toBe('333333');
  });

  it('retries expiry refresh when the action fails transiently', async () => {
    vi.mocked(getOrderReturnOtp)
      .mockResolvedValueOnce({
        success: true,
        data: { otp: '111111', expiresAt: new Date(BASE_NOW + 1000).toISOString(), attempts: 0, lockedUntil: null },
      } as never)
      .mockResolvedValueOnce({ success: false, error: 'temporary' } as never)
      .mockResolvedValue({
        success: true,
        data: { otp: '444444', expiresAt: new Date(BASE_NOW + 60_000).toISOString(), attempts: 0, lockedUntil: null },
      } as never);

    render(<ReturnOtpPanel orderId={ORDER_ID} />);
    await flush();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await flush();
    expect(getOrderReturnOtp).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    await flush();
    expect(getOrderReturnOtp).toHaveBeenCalledTimes(3);
    expect(screen.getByTestId('return-otp-code').textContent).toBe('444444');
  });
});
