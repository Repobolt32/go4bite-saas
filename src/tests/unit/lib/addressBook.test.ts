// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ADDRESS_BOOK_CAP, readAddressBook, upsertAddress, removeAddress, findAddressByCoords } from '@/lib/addressBook';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';
const ADDRESS_BOOK_KEY = 'resto_addresses_v1:tenant-a';

const invalids = [
  { label: '', address: '123 Main St', lat: 1, lng: 2, distanceKm: 1 },
  { label: 'x'.repeat(31), address: '123 Main St', lat: 1, lng: 2, distanceKm: 1 },
  { label: 'Home', address: '', lat: 1, lng: 2, distanceKm: 1 },
  { label: 'Home', address: '123 Main St', lat: 91, lng: 2, distanceKm: 1 },
  { label: 'Home', address: '123 Main St', lat: 1, lng: 181, distanceKm: 1 },
  { label: 'Home', address: '123 Main St', lat: 1, lng: 2, distanceKm: -1 },
  { label: 'Home', address: '123 Main St', lat: 1, lng: 2, distanceKm: Number.NaN },
];

describe('addressBook', () => {
  beforeEach(() => { localStorage.clear(); });
  afterEach(() => { localStorage.clear(); });

  it('starts empty and ignores corrupt JSON', () => {
    expect(readAddressBook(TENANT_A)).toEqual([]);
    localStorage.setItem(ADDRESS_BOOK_KEY, '{invalid:::');
    expect(readAddressBook(TENANT_A)).toEqual([]);
    expect(localStorage.getItem(ADDRESS_BOOK_KEY)).toBeNull();
  });

  it('upserts an entry with id, timestamp and reads it back', () => {
    const saved = upsertAddress(TENANT_A, { label: 'Home', address: 'Flat 402, Sector 15', lat: 28.7041, lng: 77.1025, distanceKm: 4.6 });
    expect(saved).not.toBeNull();
    expect(saved!.id).toBeTypeOf('string');
    expect(readAddressBook(TENANT_A)).toEqual([saved]);
    expect(localStorage.getItem(ADDRESS_BOOK_KEY)).toContain('Flat 402, Sector 15');
  });

  it('rejects invalid payloads and does not write', () => {
    for (const bad of invalids) {
      expect(upsertAddress(TENANT_A, bad as never)).toBeNull();
    }
    expect(localStorage.getItem(ADDRESS_BOOK_KEY)).toBeNull();
  });

  it('replaces an entry with identical coords instead of duplicating', () => {
    upsertAddress(TENANT_A, { label: 'Old', address: 'Old addr', lat: 28.7041, lng: 77.1025, distanceKm: 4.6 });
    upsertAddress(TENANT_A, { label: 'New', address: 'New addr', lat: 28.7041, lng: 77.1025, distanceKm: 4.7 });
    const list = readAddressBook(TENANT_A);
    expect(list).toHaveLength(1);
    expect(list[0].label).toBe('New');
  });

  it('caps each tenant at 5 entries, dropping only that tenant’s oldest addresses', () => {
    const other = upsertAddress(TENANT_B, { label: 'Home', address: 'Other Street', lat: 28.61, lng: 77.2, distanceKm: 1 });
    for (let i = 1; i <= ADDRESS_BOOK_CAP + 2; i++) {
      upsertAddress(TENANT_A, { label: `P${i}`, address: `Addr ${i}`, lat: 28.6 + i * 0.01, lng: 77.2, distanceKm: 1 + i });
    }
    const list = readAddressBook(TENANT_A);
    expect(list).toHaveLength(ADDRESS_BOOK_CAP);
    expect(list.map(a => a.label)).toEqual(['P3', 'P4', 'P5', 'P6', 'P7']);
    expect(readAddressBook(TENANT_B)).toEqual([other]);
    expect(findAddressByCoords(TENANT_A, 28.61, 77.2)).toBeNull();
    expect(removeAddress(TENANT_A, other!.id)).toEqual(list);
    expect(readAddressBook(TENANT_B)).toEqual([other]);
  });

  it('ignores a legacy global address book without migrating it', () => {
    const entry = upsertAddress(TENANT_A, { label: 'Home', address: '123 Main St', lat: 1, lng: 2, distanceKm: 3 });
    const legacy = JSON.stringify([entry]);
    localStorage.setItem('resto_addresses_v1', legacy);

    expect(readAddressBook(TENANT_B)).toEqual([]);
    expect(readAddressBook(null)).toEqual([]);
    expect(localStorage.getItem('resto_addresses_v1:tenant-b')).toBeNull();
    expect(localStorage.getItem('resto_addresses_v1')).toBe(legacy);
  });

  it.each([4, 5, 500, 501])('checks a trimmed address of %i characters before saving', (length) => {
    const address = 'a'.repeat(length);
    const result = upsertAddress(TENANT_A, { label: 'Home', address: `  ${address}  `, lat: 1, lng: 2, distanceKm: 3 });

    if (length === 5 || length === 500) {
      expect(result?.address).toBe(address);
    } else {
      expect(result).toBeNull();
    }
  });

  it('removes by id', () => {
    const a = upsertAddress(TENANT_A, { label: 'Home', address: '123 Main St', lat: 28.6, lng: 77.2, distanceKm: 1 })!;
    removeAddress(TENANT_A, a.id);
    expect(readAddressBook(TENANT_A)).toEqual([]);
  });

  it('finds by exact coords', () => {
    upsertAddress(TENANT_A, { label: 'Home', address: '123 Main St', lat: 28.7041, lng: 77.1025, distanceKm: 4.6 });
    expect(findAddressByCoords(TENANT_A, 28.7041, 77.1025)!.label).toBe('Home');
    expect(findAddressByCoords(TENANT_A, 28.7042, 77.1025)).toBeNull();
  });
});
