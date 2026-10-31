import { describe, it, expect } from 'vitest';
// @ts-expect-error - CJS module under electron/, imported directly (same pattern as electronPrint.test.ts)
import { normalizePrintConfig, normalizeCharsPerLine } from '../../../../electron/printer/printReceipt.js';

describe('normalizePrintConfig', () => {
  it('treats a legacy { ip } config as wireless (backward compatible)', () => {
    expect(normalizePrintConfig({ ip: '192.168.1.50' })).toEqual({
      connectionType: 'wireless', ip: '192.168.1.50', charsPerLine: 48,
    });
  });

  it('keeps an explicit wireless config', () => {
    expect(normalizePrintConfig({ connectionType: 'wireless', ip: '10.0.0.2' })).toEqual({
      connectionType: 'wireless', ip: '10.0.0.2', charsPerLine: 48,
    });
  });

  it('accepts a wired config with a Windows printer name', () => {
    expect(normalizePrintConfig({ connectionType: 'wired', printerName: 'EPSON TM-T82' })).toEqual({
      connectionType: 'wired', printerName: 'EPSON TM-T82', charsPerLine: 48,
    });
  });

  it('treats a bare string as a wireless IP (legacy setPrintConfig(ip))', () => {
    expect(normalizePrintConfig('192.168.1.9')).toEqual({ connectionType: 'wireless', ip: '192.168.1.9', charsPerLine: 48 });
  });

  it('keeps a supported characters-per-line width', () => {
    expect(normalizePrintConfig({ connectionType: 'wireless', ip: '10.0.0.2', charsPerLine: 32 })).toEqual({
      connectionType: 'wireless', ip: '10.0.0.2', charsPerLine: 32,
    });
  });

  it('falls back to 48 for unsupported widths', () => {
    expect(normalizeCharsPerLine(40)).toBe(48);
    expect(normalizeCharsPerLine('42')).toBe(42);
    expect(normalizeCharsPerLine(undefined)).toBe(48);
  });

  it('returns null for empty/invalid input', () => {
    expect(normalizePrintConfig(null)).toBeNull();
    expect(normalizePrintConfig({})).toBeNull();
    expect(normalizePrintConfig({ connectionType: 'wired', printerName: '   ' })).toBeNull();
    expect(normalizePrintConfig({ connectionType: 'wireless', ip: '' })).toBeNull();
  });
});
