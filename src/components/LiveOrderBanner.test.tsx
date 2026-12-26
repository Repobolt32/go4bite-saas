import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import LiveOrderBanner from './LiveOrderBanner';
import { getOrdersByPhone } from '@/app/actions/trackActions';

vi.mock('@/app/actions/trackActions', () => ({
    getOrdersByPhone: vi.fn(),
}));

vi.mock('next/link', () => ({
    default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) => (
        <a href={href} className={className}>
            {children}
        </a>
    ),
}));

vi.mock('framer-motion', () => ({
    motion: {
        div: ({ children, className }: { children: React.ReactNode; className?: string }) => (
            <div className={className}>{children}</div>
        ),
    },
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

describe('LiveOrderBanner Component', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
    });

    afterEach(() => {
        localStorage.clear();
    });

    it('renders nothing when the tenant cache has no phone', () => {
        const { container } = render(<LiveOrderBanner tenantId="tenant-a" />);
        expect(container.firstChild).toBeNull();
        expect(getOrdersByPhone).not.toHaveBeenCalled();
    });

    it('renders live order banner when active order exists for the tenant’s cached phone', async () => {
        // BUG-021/030: polling interval added; under full-suite load jsdom scheduling may near 5s — allow headroom
        localStorage.setItem('resto_customer_v1:tenant-a', JSON.stringify({
            name: 'Asha', phone: '9876543210', address: '123 Main Street', lat: null, lng: null, savedAt: 1,
        }));
        vi.mocked(getOrdersByPhone).mockResolvedValue([
            {
                id: 'order-uuid-123',
                friendly_id: '#ORD-9988',
                order_status: 'preparing',
                total_amount: 450,
                items: [],
                created_at: new Date().toISOString(),
                customer_name: 'John Doe',
                customer_phone: '9876543210',
                delivery_address: '123 Main St',
                payment_method: 'online',
                distance_km: 2.5,
                cancelled_by: null,
                cancel_reason: null,
                customer_help_message: null,
                duration_seconds: 1800,
                lat: 12.97,
                lng: 77.59,
                rider_id: null,
                rider_name: null,
                rider_phone: null,
                rider_started_at: null,
            },
        ]);

        render(<LiveOrderBanner tenantId="tenant-a" />);

        await waitFor(() => {
            expect(screen.getByText('Order in Progress')).toBeInTheDocument();
            expect(screen.getByText('#ORD-9988')).toBeInTheDocument();
        });

        const trackLink = screen.getByRole('link', { name: /track/i });
        expect(trackLink).toHaveAttribute('href', '/track/order/order-uuid-123');
    }, 10000);

    it('renders nothing when only delivered or cancelled orders exist', async () => {
        localStorage.setItem('resto_customer_v1:tenant-a', JSON.stringify({
            name: 'Asha', phone: '9876543210', address: '123 Main Street', lat: null, lng: null, savedAt: 1,
        }));
        vi.mocked(getOrdersByPhone).mockResolvedValue([
            {
                id: 'order-uuid-456',
                friendly_id: '#ORD-1122',
                order_status: 'delivered',
                total_amount: 300,
                items: [],
                created_at: new Date().toISOString(),
                customer_name: 'John Doe',
                customer_phone: '9876543210',
                delivery_address: '123 Main St',
                payment_method: 'online',
                distance_km: 2.5,
                cancelled_by: null,
                cancel_reason: null,
                customer_help_message: null,
                duration_seconds: 1800,
                lat: 12.97,
                lng: 77.59,
                rider_id: null,
                rider_name: null,
                rider_phone: null,
                rider_started_at: null,
            },
        ]);

        const { container } = render(<LiveOrderBanner tenantId="tenant-a" />);

        await waitFor(() => {
            expect(getOrdersByPhone).toHaveBeenCalledWith('9876543210');
        });

        expect(container.querySelector('div')).toBeNull();
    });
});
