// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { ADDRESS_BOOK_KEY, ADDRESS_BOOK_CAP, readAddressBook, upsertAddress, removeAddress, findAddressByCoords } from '@/lib/addressBook';

const invalids = [
  { label: '', address: 'A', lat: 1, lng: 2, distanceKm: 1 },
  { label: 'x'.repeat(31), address: 'A', lat: 1, lng: 2, distanceKm: 1 },
  { label: 'Home', address: '', lat: 1, lng: 2, distanceKm: 1 },
  { label: 'Home', address: 'A', lat: 91, lng: 2, distanceKm: 1 },
  { label: 'Home', address: 'A', lat: 1, lng: 181, distanceKm: 1 },
  { label: 'Home', address: 'A', lat: 1, lng: 2, distanceKm: -1 },
  { label: 'Home', address: 'A', lat: 1, lng: 2, distanceKm: Number.NaN },
];

describe('addressBook', () => {
  beforeEach(() => { localStorage.clear(); });
  afterEach(() => { localStorage.clear(); });

  it('starts empty and ignores corrupt JSON', () => {
    expect(readAddressBook()).toEqual([]);
    localStorage.setItem(ADDRESS_BOOK_KEY, '{invalid:::');
    expect(readAddressBook()).toEqual([]);
    expect(localStorage.getItem(ADDRESS_BOOK_KEY)).toBeNull();
  });

  it('upserts an entry with id, timestamp and reads it back', () => {
    const saved = upsertAddress({ label: 'Home', address: 'Flat 402, Sector 15', lat: 28.7041, lng: 77.1025, distanceKm: 4.6 });
    expect(saved).not.toBeNull();
    expect(saved!.id).toBeTypeOf('string');
    expect(readAddressBook()).toEqual([saved]);
    expect(localStorage.getItem(ADDRESS_BOOK_KEY)).toContain('Flat 402, Sector 15');
  });

  it('rejects invalid payloads and does not write', () => {
    for (const bad of invalids) {
      expect(upsertAddress(bad as never)).toBeNull();
    }
    expect(localStorage.getItem(ADDRESS_BOOK_KEY)).toBeNull();
  });

  it('replaces an entry with identical coords instead of duplicating', () => {
    upsertAddress({ label: 'Old', address: 'Old addr', lat: 28.7041, lng: 77.1025, distanceKm: 4.6 });
    upsertAddress({ label: 'New', address: 'New addr', lat: 28.7041, lng: 77.1025, distanceKm: 4.7 });
    const list = readAddressBook();
    expect(list).toHaveLength(1);
    expect(list[0].label).toBe('New');
  });

  it('caps at 5 entries dropping oldest, newest last', () => {
    for (let i = 1; i <= ADDRESS_BOOK_CAP + 2; i++) {
      upsertAddress({ label: `P${i}`, address: `Addr ${i}`, lat: 28.6 + i * 0.01, lng: 77.2, distanceKm: 1 + i });
    }
    const list = readAddressBook();
    expect(list).toHaveLength(ADDRESS_BOOK_CAP);
    expect(list.map(a => a.label)).toEqual(['P3', 'P4', 'P5', 'P6', 'P7']);
  });

  it('removes by id', () => {
    const a = upsertAddress({ label: 'Home', address: 'A', lat: 28.6, lng: 77.2, distanceKm: 1 })!;
    removeAddress(a.id);
    expect(readAddressBook()).toEqual([]);
  });

  it('finds by exact coords', () => {
    upsertAddress({ label: 'Home', address: 'A', lat: 28.7041, lng: 77.1025, distanceKm: 4.6 });
    expect(findAddressByCoords(28.7041, 77.1025)!.label).toBe('Home');
    expect(findAddressByCoords(28.7042, 77.1025)).toBeNull();
  });
});
