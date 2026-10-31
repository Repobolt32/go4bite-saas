import { describe, it, expect } from 'vitest';
import manifest from '@/app/manifest';

describe('PWA manifest chrome', () => {
  it('uses a white theme_color so the installed status bar is white', () => {
    const m = manifest();
    expect(m.theme_color).toBe('#ffffff');
    expect(m.background_color).toBe('#ffffff');
  });
});
