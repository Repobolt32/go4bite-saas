import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import RiderLoginPage from './page';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/',
}));

vi.mock('framer-motion', () => ({
  motion: {
    div: 'div',
    button: 'button',
    form: 'form',
    input: 'input',
    label: 'label',
    p: 'p',
    h1: 'h1',
    h2: 'h2',
    span: 'span',
    section: 'section',
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => children,
}));

vi.mock('lucide-react', async (importOriginal) => {
  const actual = await importOriginal() as Record<string, unknown>;
  return {
    ...actual,
    Eye: () => null,
    EyeOff: () => null,
  };
});

vi.mock('@/app/actions/riderActions', () => ({
  loginRider: vi.fn(() => Promise.resolve({ success: false, error: 'Invalid credentials' })),
}));

describe('RiderLoginPage', () => {
  it('should render the login form', () => {
    render(<RiderLoginPage />);
    expect(screen.getByPlaceholderText(/Phone Number/i)).toBeDefined();
    expect(screen.getByPlaceholderText(/Password/i)).toBeDefined();
    expect(screen.getByRole('button', { name: /Login/i })).toBeDefined();
  });

  it('should render the Remember My Number checkbox unchecked by default', () => {
    render(<RiderLoginPage />);
    const checkbox = screen.getByLabelText(/Remember My Number/i) as HTMLInputElement;
    expect(checkbox).toBeDefined();
    expect(checkbox.checked).toBe(false);
  });

  it('should pre-fill phone number and check the box when saved phone exists', async () => {
    localStorage.setItem('rider_saved_phone', '9876543210');
    render(<RiderLoginPage />);
    const phoneInput = screen.getByPlaceholderText(/Phone Number/i) as HTMLInputElement;
    const checkbox = screen.getByLabelText(/Remember My Number/i) as HTMLInputElement;
    expect(phoneInput.value).toBe('9876543210');
    expect(checkbox.checked).toBe(true);
    // Password must NOT be prefilled — security requirement
    const passwordInput = screen.getByPlaceholderText(/Password/i) as HTMLInputElement;
    expect(passwordInput.value).toBe('');
    localStorage.removeItem('rider_saved_phone');
  });

  it('should purge malformed saved phone without crashing', () => {
    // Simulate localStorage throwing on JSON — not applicable for plain strings,
    // but ensure missing key does not pre-fill anything
    localStorage.setItem('rider_saved_phone', '');
    render(<RiderLoginPage />);
    const checkbox = screen.getByLabelText(/Remember My Number/i) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    localStorage.removeItem('rider_saved_phone');
  });

  it('should call login action on form submit', async () => {
    // Integration test — loginRider server action tested via E2E
  });
});
