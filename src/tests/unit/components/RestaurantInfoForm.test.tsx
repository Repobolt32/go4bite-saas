import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import QRCode from 'qrcode';

const mocks = vi.hoisted(() => ({
  getRestaurantProfile: vi.fn(),
  saveRestaurantProfile: vi.fn(),
}));
const toastPush = vi.hoisted(() => vi.fn());
vi.mock('@/app/actions/restaurantProfileActions', () => mocks);
vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: toastPush }),
}));
import RestaurantInfoForm from '@/components/admin/RestaurantInfoForm';

const profileRow = {
  success: true,
  data: {
    name: 'Test Hotel',
    email: 'a@b.com',
    phone: '9123456780',
    address: '123 MG Road',
    city: 'Pune',
    state: 'Maharashtra',
    pincode: '411001',
    gstin: '07ABCDE1234F1Z5',
    fssai_license: '',
    iso_license: '',
    taxEnabled: false,
    gstRate: 12,
    billFooter: 'Visit again',
  },
};

function expectedQrPath(payload: string): string {
  const qr = QRCode.create(payload, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const data = qr.modules.data;
  const quiet = 2;
  const parts: string[] = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (data[y * size + x]) parts.push(`M${x + quiet},${y + quiet}h1v1h-1z`);
    }
  }
  return parts.join('');
}

beforeEach(() => {
  vi.clearAllMocks();
  toastPush.mockReset();
  mocks.getRestaurantProfile.mockResolvedValue(profileRow);
  mocks.saveRestaurantProfile.mockResolvedValue({ success: true });
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('RestaurantInfoForm GST toggle', () => {
  it('renders the GST breakup toggle unchecked when taxEnabled false', async () => {
    render(<RestaurantInfoForm />);
    await waitFor(() =>
      expect(screen.getByLabelText(/add gst at checkout/i)).toBeInTheDocument()
    );
    expect(screen.getByLabelText(/add gst at checkout/i)).not.toBeChecked();
  });

  it('saves taxEnabled true when toggle is switched on', async () => {
    render(<RestaurantInfoForm />);
    const toggle = await screen.findByLabelText(/add gst at checkout/i);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(mocks.saveRestaurantProfile).toHaveBeenCalled());
    expect(mocks.saveRestaurantProfile.mock.calls[0][0].taxEnabled).toBe(true);
  });
});

describe('RestaurantInfoForm billing settings', () => {
  it('renders the GST rate and bill footer from the profile', async () => {
    render(<RestaurantInfoForm />);
    expect(await screen.findByLabelText(/gst rate/i)).toHaveValue(12);
    expect(screen.getByLabelText(/bill footer/i)).toHaveValue('Visit again');
  });

  it('saves gstRate and billFooter on submit', async () => {
    render(<RestaurantInfoForm />);
    await screen.findByLabelText(/gst rate/i);
    fireEvent.change(screen.getByLabelText(/bill footer/i), { target: { value: 'Hello' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));
    await waitFor(() => expect(mocks.saveRestaurantProfile).toHaveBeenCalled());
    const payload = mocks.saveRestaurantProfile.mock.calls[0][0];
    expect(payload.gstRate).toBe(12);
    expect(payload.billFooter).toBe('Hello');
  });
});

describe('RestaurantInfoForm visiting card', () => {
  it('renders business identity and tax sections with a live visiting card preview', async () => {
    render(<RestaurantInfoForm />);

    await screen.findByLabelText(/address on visiting card/i);
    expect(screen.getByText('Business identity')).toBeInTheDocument();
    expect(screen.getByText('Tax & billing')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Visiting card preview' })).toBeInTheDocument();

    // Without a saved dedicated address the textarea defaults to the business address.
    expect(screen.getByLabelText(/address on visiting card/i)).toHaveValue('123 MG Road');
    expect(screen.getByLabelText(/address on visiting card/i)).toHaveAttribute('maxlength', '300');
    expect(screen.getByText('Test Hotel')).toBeInTheDocument();
    expect(screen.getByText('+91 91234 56780')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'WhatsApp order QR' })).toBeInTheDocument();
  });

  it('loads a saved visiting_card_address, preserving newlines', async () => {
    mocks.getRestaurantProfile.mockResolvedValueOnce({
      success: true,
      data: { ...profileRow.data, visiting_card_address: 'Shop 4\nMain Road' },
    });
    render(<RestaurantInfoForm />);

    const textarea = await screen.findByLabelText(/address on visiting card/i);
    expect(textarea).toHaveValue('Shop 4\nMain Road');
    expect(within(screen.getByRole('region', { name: 'Visiting card preview' })).getByText(/Shop 4/).textContent).toBe('Shop 4\nMain Road');
  });

  it('updates the preview live as the owner types name, phone, and card address', async () => {
    render(<RestaurantInfoForm />);
    const textarea = await screen.findByLabelText(/address on visiting card/i);

    fireEvent.change(screen.getByLabelText(/business name/i), { target: { value: 'Spice Garden' } });
    fireEvent.change(screen.getByLabelText(/^phone/i), { target: { value: '9000000001' } });
    fireEvent.change(textarea, { target: { value: 'First Line\nSecond Line' } });

    expect(screen.getByText('Spice Garden')).toBeInTheDocument();
    expect(screen.getByText('+91 90000 00001')).toBeInTheDocument();
    const addressNode = within(
      screen.getByRole('region', { name: 'Visiting card preview' }),
    ).getByText(/First Line/);
    expect(addressNode.textContent).toBe('First Line\nSecond Line');
  });

  it('submits visiting_card_address with the rest of the profile', async () => {
    render(<RestaurantInfoForm />);
    const textarea = await screen.findByLabelText(/address on visiting card/i);
    fireEvent.change(textarea, { target: { value: 'Line A\nLine B' } });
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await waitFor(() => expect(mocks.saveRestaurantProfile).toHaveBeenCalled());
    const payload = mocks.saveRestaurantProfile.mock.calls[0][0];
    expect(payload.visiting_card_address).toBe('Line A\nLine B');
  });

  it('passes the tenant slug into the preview WhatsApp QR', async () => {
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://orders.example.com');

    render(<RestaurantInfoForm tenantSlug="spice-garden" />);
    await screen.findByLabelText(/address on visiting card/i);

    const expectedMessage =
      "Hi Test Hotel, I'd like to order from our website: https://orders.example.com/spice-garden";
    const expectedUrl = `https://wa.me/919123456780?text=${encodeURIComponent(expectedMessage)}`;
    const qrSvg = screen.getByRole('img', { name: 'WhatsApp order QR' });
    expect(qrSvg.querySelector('path')?.getAttribute('d')).toBe(expectedQrPath(expectedUrl));
  });

  it('does not submit the form when a preview download button is clicked', async () => {
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://orders.example.com');
    const clickedLinks: Array<{ download: string }> = [];
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => 'blob:mock'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clickedLinks.push({ download: this.download });
    });

    render(<RestaurantInfoForm tenantSlug="spice-garden" />);
    await screen.findByLabelText(/address on visiting card/i);

    await act(async () => {
      screen.getByRole('button', { name: /Download QR \(SVG\)/i }).click();
    });
    await waitFor(() => expect(clickedLinks).toHaveLength(1), { timeout: 3000 });
    expect(clickedLinks[0].download).toBe('test-hotel-whatsapp-qr.svg');
    expect(mocks.saveRestaurantProfile).not.toHaveBeenCalled();
  });
});

describe('RestaurantInfoForm tenant isolation in preview', () => {
  it('encodes a different storefront link for a different tenant slug', async () => {
    vi.stubEnv('NEXT_PUBLIC_RESTO_APP_URL', 'https://orders.example.com');
    const { rerender } = render(<RestaurantInfoForm tenantSlug="spice-garden" />);
    await screen.findByLabelText(/address on visiting card/i);
    const pathA = screen
      .getByRole('img', { name: 'WhatsApp order QR' })
      .querySelector('path')
      ?.getAttribute('d');

    rerender(<RestaurantInfoForm tenantSlug="other-kitchen" />);
    const pathB = screen
      .getByRole('img', { name: 'WhatsApp order QR' })
      .querySelector('path')
      ?.getAttribute('d');

    expect(pathA).toBeTruthy();
    expect(pathB).toBeTruthy();
    expect(pathA).not.toBe(pathB);
  });
});
