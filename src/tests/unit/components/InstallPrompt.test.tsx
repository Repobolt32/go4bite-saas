import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import InstallPrompt from '@/components/InstallPrompt';

const originalUA = navigator.userAgent;

function setStandalone(standalone: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      matches: standalone && query.includes('standalone'),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }),
  });
}

function setUserAgent(ua: string) {
  Object.defineProperty(navigator, 'userAgent', { configurable: true, value: ua });
}

function fireInstallPrompt() {
  const event = new Event('beforeinstallprompt') as Event & {
    prompt: ReturnType<typeof vi.fn>;
    userChoice: Promise<{ outcome: string }>;
  };
  event.prompt = vi.fn().mockResolvedValue(undefined);
  event.userChoice = Promise.resolve({ outcome: 'accepted' });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}

describe('InstallPrompt', () => {
  beforeEach(() => {
    localStorage.clear();
    setStandalone(false);
    setUserAgent(originalUA);
  });

  afterEach(() => {
    cleanup();
  });

  it('renders nothing until the browser offers install', () => {
    render(<InstallPrompt />);
    expect(screen.queryByTestId('install-prompt')).not.toBeInTheDocument();
  });

  it('shows the install button when beforeinstallprompt fires and calls prompt() on click', async () => {
    render(<InstallPrompt />);
    const event = fireInstallPrompt();

    const installButton = screen.getByRole('button', { name: /^install$/i });
    fireEvent.click(installButton);

    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('install-prompt')).not.toBeInTheDocument();
  });

  it('dismiss hides the banner and snoozes future visits', () => {
    render(<InstallPrompt />);
    fireInstallPrompt();

    fireEvent.click(screen.getByRole('button', { name: /dismiss install prompt/i }));
    expect(screen.queryByTestId('install-prompt')).not.toBeInTheDocument();
    expect(localStorage.getItem('resto_install_snooze_v1')).toBeTruthy();

    cleanup();
    render(<InstallPrompt />);
    fireInstallPrompt();
    expect(screen.queryByTestId('install-prompt')).not.toBeInTheDocument();
  });

  it('shows Add to Home Screen instructions on iOS Safari instead of an install button', () => {
    setUserAgent(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
    );
    render(<InstallPrompt />);

    expect(screen.getByTestId('install-prompt')).toBeInTheDocument();
    expect(screen.getByText(/add to home screen/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^install$/i })).not.toBeInTheDocument();
  });

  it('stays hidden when already running installed (standalone)', () => {
    setStandalone(true);
    render(<InstallPrompt />);
    fireInstallPrompt();
    expect(screen.queryByTestId('install-prompt')).not.toBeInTheDocument();
  });
});
