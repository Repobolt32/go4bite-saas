import { describe, it, expect } from 'vitest';
import { recordsEqual, listsEqualById, keyedMapsEqual } from '@/lib/listEquality';

describe('recordsEqual', () => {
  it('true for deep-equal objects with different identity', () => {
    expect(recordsEqual({ a: 1, b: { c: 2 } }, { a: 1, b: { c: 2 } })).toBe(true);
  });
  it('false when a field changes', () => {
    expect(recordsEqual({ a: 1 }, { a: 2 })).toBe(false);
  });
});

describe('listsEqualById', () => {
  it('order-insensitive: same ids+content in different order → true', () => {
    const x = { id: '1', v: 'x' }, y = { id: '2', v: 'y' };
    expect(listsEqualById([x, y], [y, x])).toBe(true);
  });
  it('different length → false', () => {
    expect(listsEqualById([{ id: '1', v: 'x' }], [])).toBe(false);
  });
  it('same length, changed content → false', () => {
    expect(listsEqualById([{ id: '1', v: 'x' }], [{ id: '1', v: 'y' }])).toBe(false);
  });
});

describe('keyedMapsEqual', () => {
  it('equal contents, different identity → true', () => {
    expect(keyedMapsEqual(new Map([['a', { v: 1 }]]), new Map([['a', { v: 1 }]]))).toBe(true);
  });
  it('value change → false', () => {
    expect(keyedMapsEqual(new Map([['a', { v: 1 }]]), new Map([['a', { v: 2 }]]))).toBe(false);
  });
  it('size change → false', () => {
    expect(keyedMapsEqual(new Map([['a', { v: 1 }]]), new Map())).toBe(false);
  });
});
