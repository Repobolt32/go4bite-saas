import { describe, it, expect } from 'vitest';
import { canOptimizeImageSrc } from '@/lib/imageOptimization';

describe('canOptimizeImageSrc', () => {
  it('relative path → true', () => {
    expect(canOptimizeImageSrc('/images/food.svg')).toBe(true);
  });
  it('allowlisted host → true', () => {
    expect(canOptimizeImageSrc('https://abc123.supabase.co/storage/v1/object/public/menu/a.jpg')).toBe(true);
    expect(canOptimizeImageSrc('https://images.unsplash.com/photo-1')).toBe(true);
    expect(canOptimizeImageSrc('https://picsum.photos/seed/x/200')).toBe(true);
  });
  it('unknown host → false', () => {
    expect(canOptimizeImageSrc('https://random-cafe.example.com/dosa.jpg')).toBe(false);
  });
  it('http (insecure) → false', () => {
    expect(canOptimizeImageSrc('http://images.unsplash.com/photo-1')).toBe(false);
  });
  it('invalid string → false', () => {
    expect(canOptimizeImageSrc('not a url')).toBe(false);
  });
  it('data: URL → false', () => {
    expect(canOptimizeImageSrc('data:image/png;base64,AAAA')).toBe(false);
  });
  it('empty → false', () => {
    expect(canOptimizeImageSrc('')).toBe(false);
    expect(canOptimizeImageSrc(null)).toBe(false);
  });
});
