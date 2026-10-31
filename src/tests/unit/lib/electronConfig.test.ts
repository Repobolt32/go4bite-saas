import { describe, it, expect } from 'vitest';
// @ts-expect-error CommonJS module in electron dir
import { getValidatedServerUrl, isServerReadyStatusCode } from '../../../../electron/config';

describe('HUNT-M13: electron security and server validation', () => {
  describe('getValidatedServerUrl', () => {
    it('returns default development URL when url is not set in dev', () => {
      expect(getValidatedServerUrl(undefined, true)).toBe('http://localhost:3000');
      expect(getValidatedServerUrl('', true)).toBe('http://localhost:3000');
    });

    it('returns default production URL from ELECTRON_SERVER_URL or localhost fallback', () => {
      const prev = process.env.ELECTRON_SERVER_URL;
      try {
        delete process.env.ELECTRON_SERVER_URL;
        expect(getValidatedServerUrl(undefined, false)).toBe('http://localhost:3000');
        expect(getValidatedServerUrl('', false)).toBe('http://localhost:3000');
        process.env.ELECTRON_SERVER_URL = 'https://my-deploy.vercel.app';
        expect(getValidatedServerUrl(undefined, false)).toBe('https://my-deploy.vercel.app');
        expect(getValidatedServerUrl('', false)).toBe('https://my-deploy.vercel.app');
      } finally {
        if (prev === undefined) delete process.env.ELECTRON_SERVER_URL;
        else process.env.ELECTRON_SERVER_URL = prev;
      }
    });

    it('allows verified localhost and 127.0.0.1 URLs', () => {
      expect(getValidatedServerUrl('http://localhost:3000', false)).toBe('http://localhost:3000');
      expect(getValidatedServerUrl('http://127.0.0.1:3000', false)).toBe('http://127.0.0.1:3000');
    });

    it('allows configured production domain via ELECTRON_SERVER_URL', () => {
      const prev = process.env.ELECTRON_SERVER_URL;
      try {
        process.env.ELECTRON_SERVER_URL = 'https://my-deploy.vercel.app';
        expect(getValidatedServerUrl('https://my-deploy.vercel.app', false)).toBe('https://my-deploy.vercel.app');
        // Trailing slash is stripped
        expect(getValidatedServerUrl('https://my-deploy.vercel.app/', false)).toBe('https://my-deploy.vercel.app');
      } finally {
        if (prev === undefined) delete process.env.ELECTRON_SERVER_URL;
        else process.env.ELECTRON_SERVER_URL = prev;
      }
    });

    it('rejects arbitrary malicious origins and falls back to default', () => {
      const prev = process.env.ELECTRON_SERVER_URL;
      try {
        process.env.ELECTRON_SERVER_URL = 'https://my-deploy.vercel.app';
        expect(getValidatedServerUrl('https://evil-phishing-site.com', false)).toBe('https://my-deploy.vercel.app');
        expect(getValidatedServerUrl('javascript:alert(1)', false)).toBe('https://my-deploy.vercel.app');
        delete process.env.ELECTRON_SERVER_URL;
        expect(getValidatedServerUrl('https://evil-phishing-site.com', false)).toBe('http://localhost:3000');
        expect(getValidatedServerUrl('http://malicious.com:3000', true)).toBe('http://localhost:3000');
        expect(getValidatedServerUrl('javascript:alert(1)', false)).toBe('http://localhost:3000');
      } finally {
        if (prev === undefined) delete process.env.ELECTRON_SERVER_URL;
        else process.env.ELECTRON_SERVER_URL = prev;
      }
    });

    it('allows dev LAN and tunnel origins only in dev mode', () => {
      const prev = process.env.ELECTRON_SERVER_URL;
      try {
        process.env.ELECTRON_SERVER_URL = 'https://my-deploy.vercel.app';
        expect(getValidatedServerUrl('http://192.168.29.229:3000', true)).toBe('http://192.168.29.229:3000');
        expect(getValidatedServerUrl('https://Resto.trycloudflare.com', true)).toBe('https://Resto.trycloudflare.com');
        // In production, reject LAN and tunnel even when env is set
        expect(getValidatedServerUrl('http://192.168.29.229:3000', false)).toBe('https://my-deploy.vercel.app');
        expect(getValidatedServerUrl('https://Resto.trycloudflare.com', false)).toBe('https://my-deploy.vercel.app');
        delete process.env.ELECTRON_SERVER_URL;
        expect(getValidatedServerUrl('http://192.168.29.229:3000', false)).toBe('http://localhost:3000');
        expect(getValidatedServerUrl('https://Resto.trycloudflare.com', false)).toBe('http://localhost:3000');
      } finally {
        if (prev === undefined) delete process.env.ELECTRON_SERVER_URL;
        else process.env.ELECTRON_SERVER_URL = prev;
      }
    });

    it('TEMPLATE-DRIFT: config file contains no hardcoded legacy brand strings and is env-driven', async () => {
      const fs = await import('fs');
      const path = await import('path');
      const cfgPath = path.resolve(process.cwd(), 'electron/config.js');
      const content = fs.readFileSync(cfgPath, 'utf8');
      expect(content).not.toMatch(new RegExp(['goo', 'drest-claude'].join('')));
      expect(content).toMatch(/ELECTRON_SERVER_URL/);
      expect(content).toMatch(/configuredHost/);
    });
  });

  describe('isServerReadyStatusCode', () => {
    it('accepts 2xx and 3xx status codes', () => {
      expect(isServerReadyStatusCode(200)).toBe(true);
      expect(isServerReadyStatusCode(204)).toBe(true);
      expect(isServerReadyStatusCode(302)).toBe(true);
      expect(isServerReadyStatusCode(307)).toBe(true);
    });

    it('rejects 4xx client errors and 5xx server errors', () => {
      expect(isServerReadyStatusCode(400)).toBe(false);
      expect(isServerReadyStatusCode(404)).toBe(false);
      expect(isServerReadyStatusCode(500)).toBe(false);
      expect(isServerReadyStatusCode(502)).toBe(false);
      expect(isServerReadyStatusCode(undefined)).toBe(false);
      expect(isServerReadyStatusCode(null)).toBe(false);
    });
  });
});
