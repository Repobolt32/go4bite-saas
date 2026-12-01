import { describe, it, expect, vi } from 'vitest';

vi.hoisted(() => {
  process.env.CAPACITOR_SERVER_URL = 'https://example.com/rider';
});

import nextConfig from '../../../../next.config';
import capacitorConfig from '../../../../capacitor.config';

describe('next.config performance settings', () => {
  it('configures router staleTimes for instant back/forth navigation', () => {
    expect(nextConfig.experimental?.staleTimes).toEqual({
      dynamic: 30,
      static: 180,
    });
  });

  it('configures optimizePackageImports for heavy libraries', () => {
    expect(nextConfig.experimental?.optimizePackageImports).toContain('framer-motion');
  });

  it('configures modern image formats for smaller payload', () => {
    expect(nextConfig.images?.formats).toEqual(['image/avif', 'image/webp']);
  });
});

describe('capacitor.config performance settings', () => {
  it('points server.url to session-aware /rider entry instead of /rider/login', () => {
    expect(capacitorConfig.server?.url).toMatch(/\/rider$/);
  });

  it('disables cleartext in production configuration', () => {
    expect(capacitorConfig.server?.cleartext).toBe(false);
  });

  it('configures SplashScreen with launchAutoHide disabled', () => {
    expect(capacitorConfig.plugins?.SplashScreen?.launchAutoHide).toBe(false);
  });
});
