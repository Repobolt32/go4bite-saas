import { describe, it, expect } from 'vitest';
// @ts-expect-error - CJS module under electron/
import { friendlyError, printReceipt, testPrint } from '../../../../electron/printer/printReceipt.js';

const offline = Object.assign(new Error('connect ECONNREFUSED 192.168.1.50:9100'));

describe('friendlyError', () => {
  it('keeps the unchanged wireless offline message', () => {
    expect(friendlyError({ connectionType: 'wireless', ip: '192.168.1.50' }, offline)).toBe(
      'Printer offline at 192.168.1.50:9100 — check power, LAN cable/WiFi, and IP'
    );
  });

  it('names the printer in the wired offline message', () => {
    const msg = friendlyError({ connectionType: 'wired', printerName: 'EPSON TM-T82' }, offline);
    expect(msg).toContain('EPSON TM-T82');
    expect(msg).toMatch(/not reachable/i);
  });

  it('falls back to a generic message for unknown errors', () => {
    expect(friendlyError({ connectionType: 'wireless', ip: '1.2.3.4' }, new Error('weird'))).toMatch(/Print failed/);
  });

  it('wired generic errors include the printer name and match /Print failed/', () => {
    const msg = friendlyError({ connectionType: 'wired', printerName: 'EPSON TM-T82' }, new Error('Printer not found'));
    expect(msg).toContain('EPSON TM-T82');
    expect(msg).toMatch(/Print failed/);
  });
});

describe('no silent failure', () => {
  it('printReceipt returns { ok:false, error } when no printer is configured', async () => {
    const res = await printReceipt('kot', {} as unknown);
    expect(res.ok).toBe(false);
    expect(typeof res.error).toBe('string');
  });

  it('testPrint returns { ok:false, error } when nothing is configured', async () => {
    const res = await testPrint();
    expect(res.ok).toBe(false);
    expect(typeof res.error).toBe('string');
  });

  it('testPrint with empty wired name fails fast with validation error', async () => {
    const res = await testPrint({ connectionType: 'wired', printerName: '   ' });
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/Choose a connection type/);
  });

  it('testPrint with wired name under vitest returns ok:false without throwing', async () => {
    const res = await testPrint({ connectionType: 'wired', printerName: 'EPSON TM-T82' });
    expect(res.ok).toBe(false);
    expect(typeof res.error).toBe('string');
  });
});
