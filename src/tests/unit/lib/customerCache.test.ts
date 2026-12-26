// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { readCustomerCache, saveCustomerCache, saveSelectedDeliveryLocation } from '@/lib/customerCache';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';
const customer = { name: 'Asha', phone: '9876543210', address: '42 Main Street', lat: 24.81, lng: 85.01 };
const location = { address: '  32 Garden Road  ', lat: 24.85, lng: 85.02 };

describe('tenant customer cache', () => {
  beforeEach(() => localStorage.clear());

  it('ignores global contact and location data for every tenant', () => {
    const legacy = JSON.stringify({ ...customer, savedAt: 123 });
    localStorage.setItem('resto_customer_v1', legacy);
    localStorage.setItem('customer_phone', '9123456789');

    expect(readCustomerCache(TENANT_A)).toBeNull();
    expect(readCustomerCache(TENANT_B)).toBeNull();
    expect(readCustomerCache(null)).toBeNull();
    expect(localStorage.getItem('resto_customer_v1:tenant-a')).toBeNull();
    expect(localStorage.getItem('resto_customer_v1')).toBe(legacy);
    expect(localStorage.getItem('customer_phone')).toBe('9123456789');
  });

  it('updates a selected location while preserving that tenant’s contact details', () => {
    saveCustomerCache(TENANT_A, customer);
    expect(readCustomerCache(TENANT_B)).toBeNull();
    saveSelectedDeliveryLocation(TENANT_A, location);

    expect(readCustomerCache(TENANT_A)).toMatchObject({
      ...customer,
      address: '32 Garden Road',
      lat: location.lat,
      lng: location.lng,
    });
    expect(readCustomerCache(TENANT_B)).toBeNull();
  });

  it('remembers a location for a new tenant without copying contact details', () => {
    saveCustomerCache(TENANT_A, customer);
    saveSelectedDeliveryLocation(TENANT_B, location);

    expect(readCustomerCache(TENANT_B)).toMatchObject({ name: '', phone: '', address: '32 Garden Road' });
    expect(readCustomerCache(TENANT_A)).toMatchObject(customer);
  });

  it.each(['not-json:::', '{"name":123,"phone":null}'])('discards only the corrupt tenant entry', (raw) => {
    saveCustomerCache(TENANT_B, customer);
    localStorage.setItem('resto_customer_v1:tenant-a', raw);
    localStorage.setItem('customer_phone', '9123456789');

    expect(readCustomerCache(TENANT_A)).toBeNull();
    expect(localStorage.getItem('resto_customer_v1:tenant-a')).toBeNull();
    expect(readCustomerCache(TENANT_B)).toMatchObject(customer);
    expect(localStorage.getItem('customer_phone')).toBe('9123456789');
  });
});
