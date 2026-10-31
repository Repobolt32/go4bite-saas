import { describe, expect, it } from 'vitest';
import {
  isAllowedOrigin,
  parseDeployments,
  resolveRedirect,
} from '../../../../redirect-app/lib/resolveRedirect';

describe('resolveRedirect', () => {
  it('redirects a slug to its default subdomain with no-store semantics', () => {
    expect(resolveRedirect('/pizza-palace', '')).toEqual({
      status: 302,
      location: 'https://pizza-palace.go4bite.com/',
    });
  });

  it('preserves subpaths and query strings', () => {
    expect(resolveRedirect('/pizza-palace/track/ABC123', '?phone=999')).toEqual({
      status: 302,
      location: 'https://pizza-palace.go4bite.com/track/ABC123?phone=999',
    });
  });

  it('decodes and re-encodes path segments safely', () => {
    expect(resolveRedirect('/pizza-palace/track/a%20b', '')).toEqual({
      status: 302,
      location: 'https://pizza-palace.go4bite.com/track/a%20b',
    });
  });

  it('lowercases the slug', () => {
    expect(resolveRedirect('/Pizza-Palace', '')).toEqual({
      status: 302,
      location: 'https://pizza-palace.go4bite.com/',
    });
  });

  it('uses an explicit deployment map override', () => {
    expect(
      resolveRedirect('/pizza-palace', '', { 'pizza-palace': 'https://resto.example.com' }),
    ).toEqual({ status: 302, location: 'https://resto.example.com/' });
  });

  it.each([
    '/',
    '/admin',
    '/api',
    '/track',
    '/checkout',
    '/rider',
    '/setup',
    '/www',
    '/app',
    '/login',
    '/assets',
    '/_next/static/chunk.js',
    '/favicon.ico',
    '/robots.txt',
    '/sitemap.xml',
    '/manifest.webmanifest',
    '/terms',
    '/privacy',
  ])('returns 404 for reserved or non-restaurant path %s', (path) => {
    expect(resolveRedirect(path, '')).toMatchObject({ status: 404 });
  });

  it.each(['/ab', '/a'.repeat(41), '/pizza_palace', '/pizza palace', '/pizza%2Fpalace', '/pizza%ZZ'])(
    'returns 404 for invalid slug %s',
    (path) => {
      expect(resolveRedirect(path, '')).toMatchObject({ status: 404 });
    },
  );

  it('rejects path traversal segments', () => {
    expect(resolveRedirect('/pizza-palace/../admin', '')).toMatchObject({ status: 404 });
    expect(resolveRedirect('/pizza-palace/%2e%2e/admin', '')).toMatchObject({ status: 404 });
  });

  it('ignores unsafe deployment origins', () => {
    const deployments = parseDeployments(
      JSON.stringify({
        'pizza-palace': 'http://evil.example.com',
        'burger-barn': 'javascript:alert(1)',
        'taco-town': 'http://localhost:3001',
      }),
    );
    expect(deployments).toEqual({ 'taco-town': 'http://localhost:3001' });
  });

  it('tolerates malformed deployment JSON', () => {
    expect(parseDeployments('{not json')).toEqual({});
    expect(parseDeployments('[]')).toEqual({});
  });

  it('validates origins', () => {
    expect(isAllowedOrigin('https://pizza.go4bite.com')).toBe(true);
    expect(isAllowedOrigin('http://localhost:3000')).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:3000')).toBe(true);
    expect(isAllowedOrigin('http://pizza.go4bite.com')).toBe(false);
    expect(isAllowedOrigin('https://user:pass@pizza.go4bite.com')).toBe(false);
    expect(isAllowedOrigin('not-a-url')).toBe(false);
  });

});
