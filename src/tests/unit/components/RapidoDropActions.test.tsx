import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import RapidoDropActions, {
  getRapidoStoreUrl,
  RAPIDO_APP_URL,
  RAPIDO_PLAY_STORE_URL,
  RAPIDO_APP_STORE_URL,
} from '@/components/RapidoDropActions';

const DETAILS = {
  receiverName: 'Jane Doe',
  phone: '9876543210',
  address: '123 MG Road, Bengaluru',
  location: '12.9716, 77.5946',
};

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', {
    value,
    configurable: true,
    writable: true,
  });
}

function setUserAgent(value: string) {
  Object.defineProperty(navigator, 'userAgent', {
    value,
    configurable: true,
  });
}

describe('RapidoDropActions', () => {
  beforeEach(() => {
    setClipboard(undefined);
    setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    setClipboard(undefined);
    setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36');
  });

  it('renders the four receiver rows with a copy button each and an Open Rapido button', () => {
    render(<RapidoDropActions {...DETAILS} />);

    expect(screen.getByText('Receiver name')).toBeInTheDocument();
    expect(screen.getByText('Jane Doe')).toBeInTheDocument();
    expect(screen.getByText('Phone')).toBeInTheDocument();
    expect(screen.getByText('9876543210')).toBeInTheDocument();
    expect(screen.getByText('Address')).toBeInTheDocument();
    expect(screen.getByText('123 MG Road, Bengaluru')).toBeInTheDocument();
    expect(screen.getByText('Location')).toBeInTheDocument();
    expect(screen.getByText('12.9716, 77.5946')).toBeInTheDocument();

    expect(screen.getByRole('button', { name: /copy receiver name/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy phone/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy address/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy location/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /open rapido/i })).toBeInTheDocument();
  });

  it('omits the Location row when location is missing', () => {
    render(<RapidoDropActions {...DETAILS} location={null} />);

    expect(screen.queryByText('Location')).not.toBeInTheDocument();
    expect(screen.queryByText('12.9716, 77.5946')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /copy location/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /copy address/i })).toBeInTheDocument();
  });

  it('copies via navigator.clipboard and shows Copied feedback for ~1.5s', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });

    render(<RapidoDropActions {...DETAILS} />);
    const phoneBtn = screen.getByRole('button', { name: /copy phone/i });

    await act(async () => {
      fireEvent.click(phoneBtn);
    });

    expect(writeText).toHaveBeenCalledWith('9876543210');
    expect(phoneBtn).toHaveTextContent('Copied');

    await act(async () => {
      vi.advanceTimersByTime(1499);
    });
    expect(phoneBtn).toHaveTextContent('Copied');

    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(phoneBtn).toHaveTextContent('Copy');
  });

  it('falls back to a textarea + execCommand on plain HTTP when clipboard is unavailable', async () => {
    setClipboard(undefined);
    let copiedValue = '';
    const execCommand = vi.fn(() => {
      const active = document.activeElement as HTMLTextAreaElement | null;
      copiedValue = active?.value ?? '';
      return true;
    });
    Object.defineProperty(document, 'execCommand', {
      value: execCommand,
      configurable: true,
      writable: true,
    });

    render(<RapidoDropActions {...DETAILS} />);
    const addressBtn = screen.getByRole('button', { name: /copy address/i });

    await act(async () => {
      fireEvent.click(addressBtn);
    });

    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(copiedValue).toBe('123 MG Road, Bengaluru');
    expect(addressBtn).toHaveTextContent('Copied');
  });

  it('falls back to execCommand when clipboard.writeText rejects', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) });
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', {
      value: execCommand,
      configurable: true,
      writable: true,
    });

    render(<RapidoDropActions {...DETAILS} />);
    const nameBtn = screen.getByRole('button', { name: /copy receiver name/i });

    await act(async () => {
      fireEvent.click(nameBtn);
    });

    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(nameBtn).toHaveTextContent('Copied');
  });

  it('does not show Copied feedback when copying fails completely', async () => {
    setClipboard(undefined);
    Object.defineProperty(document, 'execCommand', {
      value: vi.fn(() => false),
      configurable: true,
      writable: true,
    });

    render(<RapidoDropActions {...DETAILS} />);
    const nameBtn = screen.getByRole('button', { name: /copy receiver name/i });

    await act(async () => {
      fireEvent.click(nameBtn);
    });

    expect(nameBtn).toHaveTextContent('Copy');
  });

  it('opens rapido:// and falls back to the Play Store after 1500ms on Android/other OS', () => {
    vi.useFakeTimers();
    const navigate = vi.fn();
    setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile');

    render(<RapidoDropActions {...DETAILS} navigate={navigate} />);
    fireEvent.click(screen.getByRole('button', { name: /open rapido/i }));

    expect(navigate).toHaveBeenCalledWith(RAPIDO_APP_URL);
    expect(navigate).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(1499);
    });
    expect(navigate).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(navigate).toHaveBeenLastCalledWith(RAPIDO_PLAY_STORE_URL);
    expect(RAPIDO_PLAY_STORE_URL).toContain('com.rapido.passenger');
  });

  it('falls back to the App Store on iOS', () => {
    vi.useFakeTimers();
    const navigate = vi.fn();
    setUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
    );

    render(<RapidoDropActions {...DETAILS} navigate={navigate} />);
    fireEvent.click(screen.getByRole('button', { name: /open rapido/i }));

    expect(navigate).toHaveBeenCalledWith(RAPIDO_APP_URL);
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(navigate).toHaveBeenLastCalledWith(RAPIDO_APP_STORE_URL);
  });

  it('getRapidoStoreUrl picks the store by user agent', () => {
    expect(getRapidoStoreUrl('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe(
      RAPIDO_APP_STORE_URL,
    );
    expect(getRapidoStoreUrl('Mozilla/5.0 (Linux; Android 14)')).toBe(RAPIDO_PLAY_STORE_URL);
    expect(RAPIDO_APP_URL).toBe('rapido://');
  });
});
