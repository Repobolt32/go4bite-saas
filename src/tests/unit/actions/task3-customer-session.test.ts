import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockJwtVerify = vi.hoisted(() => vi.fn());
const mockSign = vi.hoisted(() => vi.fn().mockResolvedValue('mock-jwt-token'));

vi.mock('jose', () => ({
    jwtVerify: (...args: unknown[]) => mockJwtVerify(...args),
    SignJWT: class SignJWT {
        constructor(public payload: Record<string, unknown>) { }
        setProtectedHeader() { return this; }
        setIssuedAt() { return this; }
        setExpirationTime() { return this; }
        setIssuer() { return this; }
        setAudience() { return this; }
        sign = mockSign;
    },
}));

vi.mock('next/headers', () => ({
    cookies: vi.fn(),
}));

import { cookies } from 'next/headers';
import { signCustomerSession, verifyCustomerSession } from '@/lib/auth';

describe('Task 3 â€” Customer Session Order ID Binding', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('should sign customer session containing phone and orderIds', async () => {
        const phone = '9876543210';
        const orderIds = ['order-1', 'order-2'];
        const token = await signCustomerSession(phone, orderIds);

        expect(token).toBe('mock-jwt-token');
        expect(mockSign).toHaveBeenCalledOnce();
    });

    it('should verify customer session and extract orderIds array', async () => {
        mockJwtVerify.mockResolvedValue({
            payload: { phone: '9876543210', orderIds: ['order-1', 'order-2'], role: 'customer' },
        });

        vi.mocked(cookies).mockResolvedValue({
            get: vi.fn().mockReturnValue({ value: 'valid-token' }),
        } as unknown as Awaited<ReturnType<typeof cookies>>);

        const result = await verifyCustomerSession();
        expect(result.success).toBe(true);
        expect(result.session?.phone).toBe('9876543210');
        expect(result.session?.orderIds).toEqual(['order-1', 'order-2']);
    });

    it('should return empty orderIds array when payload.orderIds is not an array', async () => {
        mockJwtVerify.mockResolvedValue({
            payload: { phone: '9876543210', orderIds: null, role: 'customer' },
        });

        vi.mocked(cookies).mockResolvedValue({
            get: vi.fn().mockReturnValue({ value: 'valid-token' }),
        } as unknown as Awaited<ReturnType<typeof cookies>>);

        const result = await verifyCustomerSession();
        expect(result.success).toBe(true);
        expect(result.session?.orderIds).toEqual([]);
    });
});

