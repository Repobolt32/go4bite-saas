import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import AdminLayout from '@/app/admin/layout';
import { acceptOrder, getAdminLayoutSnapshot } from '@/app/actions/ownerActions';
import type { Database } from '@/types/database.types';

// Mock useRouter, usePathname
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/admin/orders',
}));

// Mock action functions
vi.mock('@/app/actions/authActions', () => ({
  logout: vi.fn(),
}));
vi.mock('@/app/actions/settingsActions', () => ({
  getAppSettings: vi.fn().mockResolvedValue({ success: true, data: { delivery_enabled: true } }),
  updateAppSettings: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock('@/app/actions/ownerActions', () => ({
  acceptOrder: vi.fn().mockResolvedValue({ success: true }),
  getAdminLayoutSnapshot: vi.fn().mockResolvedValue({
    success: true,
    data: {
      deliveryEnabled: true,
      confirmedOrders: [],
      cancelledOrders: [],
      autoCompleted: [],
    },
  }),
}));
vi.mock('@/app/actions/adminActions', () => ({
  getAdminOrderById: vi.fn().mockResolvedValue(null),
  getTodayCancelledOrders: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/lib/printing/client', () => ({
  printReceipt: mocks.printReceipt,
  canPrint: () => false,
  PRINT_SKIPPED: 'PRINT_SKIPPED_NO_ELECTRON',
}));

// Mock Lucide icons
vi.mock('lucide-react', () => ({
  ShoppingBag: () => null,
  LogOut: () => null,
  Bell: () => null,
  ChefHat: () => null,
  ChevronRight: () => null,
  Menu: () => null,
  X: () => null,
  BarChart3: () => null,
  Phone: () => null,
  MessageSquare: () => null,
  AlertTriangle: () => null,
  Clock: () => null,
  ExternalLink: () => null,
  History: () => null,
  Tag: () => null,
  Bike: () => null,
  CreditCard: () => null,
  Settings: () => null,
  Star: () => null,
}));

// Mock components
vi.mock('@/components/admin/AdminSearchBar', () => ({
  default: () => <div data-testid="search-bar" />,
}));
vi.mock('@/components/admin/RestaurantSwitcher', () => ({
  default: () => <div data-testid="restaurant-switcher" />,
}));

const mocks = vi.hoisted(() => ({
  mockChannel: vi.fn(),
  mockOn: vi.fn(),
  mockSubscribe: vi.fn(),
  mockRemoveChannel: vi.fn(),
  mockSelect: vi.fn(),
  mockEq: vi.fn(),
  mockSingle: vi.fn(),
  mockGte: vi.fn(),
  mockOrder: vi.fn(),
  mockFrom: vi.fn(),
  printReceipt: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock('@/lib/supabase', () => {
  const chain = {
    select: mocks.mockSelect,
    eq: mocks.mockEq,
    single: mocks.mockSingle,
    gte: mocks.mockGte,
    order: mocks.mockOrder,
  };
  mocks.mockFrom.mockReturnValue(chain);
  mocks.mockSelect.mockReturnValue(chain);
  mocks.mockEq.mockReturnValue(chain);
  mocks.mockSingle.mockReturnValue(chain);
  mocks.mockGte.mockReturnValue(chain);
  mocks.mockOrder.mockReturnValue(chain);

  return {
    supabase: {
      from: mocks.mockFrom,
      channel: mocks.mockChannel,
      removeChannel: mocks.mockRemoveChannel,
    },
  };
});

// Electron API mock
const mockElectronAPI = {
  showBellWindow: vi.fn(),
  hideBellWindow: vi.fn(),
  updateTrayBadge: vi.fn(),
  playNotificationSound: vi.fn(),
  onAcceptOrderFromBell: vi.fn(() => vi.fn()),
  onDismissOrderFromBell: vi.fn(() => vi.fn()),
};

const mockOrderData = {
  id: '00000000-0000-0000-0000-000000000001',
  friendly_id: '#1001',
  customer_name: 'Test Customer',
  customer_phone: '9876543210',
  delivery_address: '123 Test St',
  order_status: 'confirmed',
  payment_status: 'paid',
  payment_method: 'online',
  total_amount: 500,
  items: [{ name: 'Test Item', quantity: 2, price: 250 }],
  created_at: '2026-05-19T10:00:00Z',
};

describe('AdminLayout Electron Bell Triggers', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mocks.mockChannel.mockReturnValue({
      on: mocks.mockOn.mockImplementation((_event: string, _filter: unknown, _callback: (...args: unknown[]) => void) => {
        return mocks.mockChannel();
      }),
      subscribe: mocks.mockSubscribe,
    });

    // Default Supabase query mock: empty tables
    mocks.mockFrom.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({ data: null, error: null }),
      gte: vi.fn().mockReturnThis(),
      order: vi.fn().mockResolvedValue({ data: [], error: null }),
    });
  });

  it('should render children and not trigger bell when no confirmed orders exist', async () => {
    // Set up Electron API on window
    const win = window as unknown as { electronAPI: typeof mockElectronAPI };
    win.electronAPI = mockElectronAPI;
    mockElectronAPI.showBellWindow.mockClear();
    mockElectronAPI.updateTrayBadge.mockClear();

    render(
      <AdminLayout>
        <div data-testid="admin-child">Dashboard Content</div>
      </AdminLayout>
    );

    expect(screen.getByTestId('admin-child')).toBeInTheDocument();
    expect(mockElectronAPI.showBellWindow).not.toHaveBeenCalled();

    delete (window as unknown as Record<string, unknown>).electronAPI;
  });

  it('should call showBellWindow and updateTrayBadge when confirmed orders are loaded', async () => {
    const win = window as unknown as { electronAPI: typeof mockElectronAPI };
    win.electronAPI = mockElectronAPI;
    mockElectronAPI.showBellWindow.mockClear();
    mockElectronAPI.updateTrayBadge.mockClear();

    // Mock initial layout snapshot to return 1 confirmed order
    vi.mocked(getAdminLayoutSnapshot).mockResolvedValueOnce({
      success: true,
      data: {
        deliveryEnabled: true,
        confirmedOrders: [mockOrderData as unknown as Database['public']['Tables']['orders']['Row']],
        cancelledOrders: [],
        autoCompleted: [],
      },
    });

    await act(async () => {
      render(
        <AdminLayout>
          <div>Content</div>
        </AdminLayout>
      );
    });

    expect(mockElectronAPI.showBellWindow).toHaveBeenCalledWith({
      id: mockOrderData.id,
      customer_name: mockOrderData.customer_name,
      items_summary: '2x Test Item',
      total_amount: mockOrderData.total_amount,
    });
    expect(mockElectronAPI.updateTrayBadge).toHaveBeenCalledWith(1);

    delete (window as unknown as Record<string, unknown>).electronAPI;
  });

  it('prunes confirmed orders that leave the snapshot on a poll', async () => {
    const win = window as unknown as { electronAPI: typeof mockElectronAPI };
    win.electronAPI = mockElectronAPI;
    mockElectronAPI.showBellWindow.mockClear();
    mockElectronAPI.updateTrayBadge.mockClear();
    mockElectronAPI.hideBellWindow.mockClear();

    vi.useFakeTimers();
    try {
      const snapshot = (orders: unknown[]) => ({
        success: true as const,
        data: {
          deliveryEnabled: true,
          confirmedOrders: orders as Database['public']['Tables']['orders']['Row'][],
          cancelledOrders: [],
          autoCompleted: [],
        },
      });
      vi.mocked(getAdminLayoutSnapshot)
        .mockResolvedValueOnce(snapshot([mockOrderData]))
        .mockResolvedValueOnce(snapshot([]));

      await act(async () => {
        render(
          <AdminLayout>
            <div>Content</div>
          </AdminLayout>
        );
      });

      expect(mockElectronAPI.showBellWindow).toHaveBeenCalled();
      expect(mockElectronAPI.updateTrayBadge).toHaveBeenLastCalledWith(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(15000);
      });

      expect(mockElectronAPI.hideBellWindow).toHaveBeenCalled();
      expect(mockElectronAPI.updateTrayBadge).toHaveBeenLastCalledWith(0);
    } finally {
      vi.useRealTimers();
    }

    delete (window as unknown as Record<string, unknown>).electronAPI;
  });

  it('accepts bell orders without auto-printing KOT (manual print only)', async () => {
    const win = window as unknown as { electronAPI: typeof mockElectronAPI };
    win.electronAPI = mockElectronAPI;

    render(
      <AdminLayout>
        <div>Content</div>
      </AdminLayout>
    );

    const bellAccept = mockElectronAPI.onAcceptOrderFromBell.mock
      .calls[0][0] as (orderData: { id: string }) => Promise<void>;
    await act(async () => {
      await bellAccept({ id: '00000000-0000-0000-0000-000000000001' });
    });

    expect(vi.mocked(acceptOrder)).toHaveBeenCalledWith('00000000-0000-0000-0000-000000000001');
    expect(mocks.printReceipt).not.toHaveBeenCalled();

    delete (window as unknown as Record<string, unknown>).electronAPI;
  });
});
