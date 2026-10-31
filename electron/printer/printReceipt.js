const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const { ThermalPrinter, PrinterTypes } = require('node-thermal-printer');
const { buildKOT } = require('./kot');
const { buildBill } = require('./bill');

function configPath() {
  return path.join(app.getPath('userData'), 'print-config.json');
}

const ALLOWED_WIDTHS = [32, 35, 42, 48];

function normalizeCharsPerLine(value) {
  const n = Number(value);
  return ALLOWED_WIDTHS.includes(n) ? n : 48;
}

// Accepts a legacy string IP, a legacy { ip }, or the new connection object.
function normalizePrintConfig(parsed) {
  if (!parsed) return null;
  if (typeof parsed === 'string') parsed = { ip: parsed };
  if (typeof parsed !== 'object') return null;

  const charsPerLine = normalizeCharsPerLine(parsed.charsPerLine);
  if (parsed.connectionType === 'wired') {
    const printerName = String(parsed.printerName || '').trim();
    return printerName ? { connectionType: 'wired', printerName, charsPerLine } : null;
  }
  const ip = String(parsed.ip || '').trim();
  return ip ? { connectionType: 'wireless', ip, charsPerLine } : null;
}

function loadPrintConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    return normalizePrintConfig(parsed);
  } catch {
    return null;
  }
}

function validateIp(ip) {
  const clean = String(ip || '').trim();
  if (!/^[0-9]{1,3}(\.[0-9]{1,3}){3}$/.test(clean)) {
    throw new Error('Enter a valid printer IP, e.g. 192.168.1.50');
  }
  return clean;
}

function savePrintConfig(input) {
  const normalized = normalizePrintConfig(input);
  if (!normalized) {
    throw new Error('Choose a connection type and enter a printer IP or Windows printer name.');
  }
  if (normalized.connectionType === 'wireless') normalized.ip = validateIp(normalized.ip);

  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(normalized, null, 2));
  return normalized;
}

function makePrinter(cfg) {
  if (cfg.connectionType === 'wired') {
    let driver;
    try {
      driver = require('@thesusheer/electron-printer');
    } catch {
      throw new Error('USB printing needs the printer driver — reinstall the desktop app.');
    }
    return new ThermalPrinter({
      type: PrinterTypes.EPSON,
      interface: `printer:${cfg.printerName}`,
      width: cfg.charsPerLine,
      driver,
    });
  }
  return new ThermalPrinter({
    type: PrinterTypes.EPSON,
    interface: `tcp://${cfg.ip}:9100`,
    width: cfg.charsPerLine,
    options: { timeout: 3000 },
  });
}

function friendlyError(cfg, err) {
  const message = err instanceof Error ? err.message : String(err);
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|timeout|EHOSTUNREACH/i.test(message)) {
    if (cfg.connectionType === 'wired') {
      return `Printer "${cfg.printerName}" not reachable — check it is powered on and installed as a Windows printer`;
    }
    return `Printer offline at ${cfg.ip}:9100 — check power, LAN cable/WiFi, and IP`;
  }
  if (cfg.connectionType === 'wired') {
    return `Print failed for "${cfg.printerName}": ${message}`;
  }
  return `Print failed: ${message}`;
}

async function printReceipt(kind, dto) {
  const cfg = loadPrintConfig();
  if (!cfg) return { ok: false, error: 'Printer not configured — choose a connection in Settings' };
  try {
    const printer = makePrinter(cfg);
    if (kind === 'kot') buildKOT(printer, dto, cfg.charsPerLine);
    else buildBill(printer, dto, cfg.charsPerLine);
    await printer.execute();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: friendlyError(cfg, err) };
  }
}

async function testPrint(configOrIp) {
  let cfg = normalizePrintConfig(configOrIp);
  if (!cfg) {
    if (configOrIp == null) cfg = loadPrintConfig();
    else return { ok: false, error: 'Choose a connection type and enter a printer IP or Windows printer name.' };
  }
  if (!cfg) return { ok: false, error: 'Printer not configured — choose a connection and enter the details in Settings' };
  try {
    if (cfg.connectionType === 'wireless') cfg.ip = validateIp(cfg.ip);
    const printer = makePrinter(cfg);
    printer.alignCenter();
    printer.bold(true);
    printer.println('PRINTER TEST');
    printer.bold(false);
    printer.println(cfg.connectionType === 'wired' ? `Printer: ${cfg.printerName}` : `IP: ${cfg.ip}`);
    printer.println(`Width: ${cfg.charsPerLine} chars`);
    printer.cut();
    await printer.execute();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: friendlyError(cfg, err) };
  }
}

module.exports = {
  printReceipt, testPrint, loadPrintConfig, savePrintConfig, validateIp, normalizePrintConfig, normalizeCharsPerLine, friendlyError,
};
