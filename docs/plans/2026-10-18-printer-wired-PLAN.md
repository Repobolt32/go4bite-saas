# Printer Wired + Wireless Connection Setting Implementation Plan (Spec Part D)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the existing wireless (TCP 9100) printing path byte-identical, and add a selectable "wired (USB)" connection type that prints through the Windows print spooler, with a Test Print for both and clear errors — all configured from settings, not code.

**Architecture:** The Electron main process owns printing. The persisted config (`print-config.json` in `app.getPath('userData')`) grows from `{ ip }` to `{ connectionType: 'wireless' | 'wired', ip?, printerName? }` with automatic backward-compat normalization of old `{ ip }` files. `makePrinter()` picks `tcp://<ip>:9100` (network adapter) or `printer:<Name>` + the `@thesusheer/electron-printer` N-API driver (Windows spool, RAW). ESC/POS content generation in `bill.js`/`kot.js` is untouched. The renderer settings panel and the IPC/preload signatures pass a config object instead of a bare IP string.

**Tech Stack:** Electron 42 (main/preload), `node-thermal-printer@4.6.1` (`tcp://` = Network adapter, `printer:` = Windows spool), `@thesusheer/electron-printer` (prebuilt N-API driver, no recompile), Next.js client component, Vitest.

## Global Constraints

- Wireless behavior must be **byte-identical**: same `tcp://<ip>:9100`, `PrinterTypes.EPSON`, `width: 48`, `options: { timeout: 3000 }`, same `friendlyError` string for network failures.
- Connection details come from settings/config, never code (no restaurant values in `src/`, `electron/`, or migrations — TEMPLATE-DRIFT gate must stay green).
- `printReceipt`/`testPrint` always resolve to `{ ok, error? }` and never throw across IPC; `set-print-config` returns `{ success, data?, error? }`.
- `bill.js`/`kot.js` are not modified — only the printer object handed to them changes.
- Documented assumption: content is Epson-oriented ESC/POS; non-Epson brands may need a different `PrinterTypes`.
- Verification tier: **Tier 1** after each task; **Tier 2** (`npm run build`) once at the end. Physical printing is manual (hardware) — not automatable.

---

### Task 1: Config model + wired printer support in the printer service

**Files:**
- Modify: `electron/printer/printReceipt.js:8-93`
- Test: `src/tests/unit/printer/printConfig.test.ts` (new)

**Interfaces:**
- Produces:
  - `normalizePrintConfig(parsed): { connectionType: 'wireless'; ip: string } | { connectionType: 'wired'; printerName: string } | null`
  - `loadPrintConfig(): PrintConfig | null`
  - `savePrintConfig(input: unknown): PrintConfig`
  - `validateIp(ip): string` (unchanged)
  - `printReceipt(kind, dto): Promise<{ ok: boolean; error?: string }>`
  - `testPrint(configOrIp?): Promise<{ ok: boolean; error?: string }>`

- [ ] **Step 1: Write the failing test**

Create `src/tests/unit/printer/printConfig.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
// @ts-expect-error - CJS module under electron/, imported directly (same pattern as electronPrint.test.ts)
import { normalizePrintConfig } from '../../../../electron/printer/printReceipt.js';

describe('normalizePrintConfig', () => {
  it('treats a legacy { ip } config as wireless (backward compatible)', () => {
    expect(normalizePrintConfig({ ip: '192.168.1.50' })).toEqual({
      connectionType: 'wireless', ip: '192.168.1.50',
    });
  });

  it('keeps an explicit wireless config', () => {
    expect(normalizePrintConfig({ connectionType: 'wireless', ip: '10.0.0.2' })).toEqual({
      connectionType: 'wireless', ip: '10.0.0.2',
    });
  });

  it('accepts a wired config with a Windows printer name', () => {
    expect(normalizePrintConfig({ connectionType: 'wired', printerName: 'EPSON TM-T82' })).toEqual({
      connectionType: 'wired', printerName: 'EPSON TM-T82',
    });
  });

  it('treats a bare string as a wireless IP (legacy setPrintConfig(ip))', () => {
    expect(normalizePrintConfig('192.168.1.9')).toEqual({ connectionType: 'wireless', ip: '192.168.1.9' });
  });

  it('returns null for empty/invalid input', () => {
    expect(normalizePrintConfig(null)).toBeNull();
    expect(normalizePrintConfig({})).toBeNull();
    expect(normalizePrintConfig({ connectionType: 'wired', printerName: '   ' })).toBeNull();
    expect(normalizePrintConfig({ connectionType: 'wireless', ip: '' })).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/printer/printConfig.test.ts`
Expected: FAIL — `normalizePrintConfig` is not exported.

- [ ] **Step 3: Implement the config model + wired printing**

Rewrite the relevant parts of `electron/printer/printReceipt.js`:

```js
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const { ThermalPrinter, PrinterTypes } = require('node-thermal-printer');
const { buildKOT } = require('./kot');
const { buildBill } = require('./bill');

function configPath() {
  return path.join(app.getPath('userData'), 'print-config.json');
}

// Accepts a legacy string IP, a legacy { ip }, or the new connection object.
function normalizePrintConfig(parsed) {
  if (!parsed) return null;
  if (typeof parsed === 'string') parsed = { ip: parsed };
  if (typeof parsed !== 'object') return null;

  if (parsed.connectionType === 'wired') {
    const printerName = String(parsed.printerName || '').trim();
    return printerName ? { connectionType: 'wired', printerName } : null;
  }
  const ip = String(parsed.ip || '').trim();
  return ip ? { connectionType: 'wireless', ip } : null;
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
      width: 48,
      driver,
    });
  }
  return new ThermalPrinter({
    type: PrinterTypes.EPSON,
    interface: `tcp://${cfg.ip}:9100`,
    width: 48,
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
  return `Print failed: ${message}`;
}

async function printReceipt(kind, dto) {
  const cfg = loadPrintConfig();
  if (!cfg) return { ok: false, error: 'Printer not configured — choose a connection in Settings' };
  try {
    const printer = makePrinter(cfg);
    if (kind === 'kot') buildKOT(printer, dto);
    else buildBill(printer, dto);
    await printer.execute();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: friendlyError(cfg, err) };
  }
}

async function testPrint(configOrIp) {
  let cfg = normalizePrintConfig(configOrIp);
  if (!cfg) cfg = loadPrintConfig();
  if (!cfg) return { ok: false, error: 'Printer not configured — choose a connection and enter the details in Settings' };
  try {
    if (cfg.connectionType === 'wireless') cfg.ip = validateIp(cfg.ip);
    const printer = makePrinter(cfg);
    printer.alignCenter();
    printer.bold(true);
    printer.println('PRINTER TEST');
    printer.bold(false);
    printer.println(cfg.connectionType === 'wired' ? `Printer: ${cfg.printerName}` : `IP: ${cfg.ip}`);
    printer.cut();
    await printer.execute();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: friendlyError(cfg, err) };
  }
}

module.exports = {
  printReceipt, testPrint, loadPrintConfig, savePrintConfig, validateIp, normalizePrintConfig,
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/tests/unit/printer/printConfig.test.ts src/tests/unit/printer/electronPrint.test.ts`
Expected: PASS (the new test plus the existing printer suite — confirms no regression to `bill`/`kot`/`billMath`).

- [ ] **Step 5: Commit**

```bash
git add electron/printer/printReceipt.js src/tests/unit/printer/printConfig.test.ts
git commit -m "feat(printer): connection-type config model and wired (USB) printing"
```

---

### Task 2: Pass a config object through IPC + preload

**Files:**
- Modify: `electron/main.js:284-301`
- Modify: `electron/preload.js:12-15`

**Interfaces:**
- Consumes: `savePrintConfig(input)`, `testPrint(configOrIp)` (Task 1).
- Produces (renderer API): `getPrintConfig()`, `setPrintConfig(config)`, `testPrint(config)`.

- [ ] **Step 1: Update the IPC handlers**

In `electron/main.js`, change the handler parameter names/pass-through (logic otherwise unchanged):

```js
ipcMain.handle('test-print', (_event, config) => printerService.testPrint(config));
ipcMain.handle('get-print-config', () => printerService.loadPrintConfig());
ipcMain.handle('set-print-config', (_event, config) => {
  try { return { success: true, data: printerService.savePrintConfig(config) }; }
  catch (err) { return { success: false, error: err instanceof Error ? err.message : String(err) }; }
});
```

- [ ] **Step 2: Update preload exposures**

In `electron/preload.js`, rename the two parameters:

```js
  testPrint: (config) => ipcRenderer.invoke('test-print', config),
  getPrintConfig: () => ipcRenderer.invoke('get-print-config'),
  setPrintConfig: (config) => ipcRenderer.invoke('set-print-config', config),
```

- [ ] **Step 3: Verify the Electron main bundle still parses**

Run: `node --check electron/main.js; node --check electron/preload.js`
Expected: no output (syntax OK).

- [ ] **Step 4: Commit**

```bash
git add electron/main.js electron/preload.js
git commit -m "feat(printer): pass connection config through IPC/preload"
```

---

### Task 3: Settings UI — connection type selector with adaptive fields

**Files:**
- Modify: `src/components/admin/PrinterSettingsPanel.tsx:6-85`
- Modify: `src/tests/unit/components/PrinterSettingsPanel.test.tsx:21-59`

**Interfaces:**
- Consumes: renderer API from Task 2.
- Produces: `PrintConfig = { connectionType: 'wireless' | 'wired'; ip?: string; printerName?: string }`.

- [ ] **Step 1: Update the tests**

Replace the two Electron-presence tests in `src/tests/unit/components/PrinterSettingsPanel.test.tsx` with config-object assertions and a wired case:

```tsx
  it('loads a wireless config, saves, and test prints (config object)', async () => {
    const api = {
      getPrintConfig: vi.fn().mockResolvedValue({ connectionType: 'wireless', ip: '192.168.1.50' }),
      setPrintConfig: vi.fn().mockResolvedValue({ success: true, data: { connectionType: 'wireless', ip: '192.168.1.60' } }),
      testPrint: vi.fn().mockResolvedValue({ ok: true }),
    };
    // @ts-expect-error test injection
    window.electronAPI = api;

    render(<PrinterSettingsPanel />);
    await waitFor(() => expect(screen.getByLabelText(/printer ip/i)).toHaveValue('192.168.1.50'));

    fireEvent.change(screen.getByLabelText(/printer ip/i), { target: { value: '192.168.1.60' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() =>
      expect(api.setPrintConfig).toHaveBeenCalledWith({ connectionType: 'wireless', ip: '192.168.1.60' })
    );

    fireEvent.click(screen.getByRole('button', { name: /test print/i }));
    await waitFor(() =>
      expect(api.testPrint).toHaveBeenCalledWith({ connectionType: 'wireless', ip: '192.168.1.60' })
    );
  });

  it('supports wired mode with a Windows printer name', async () => {
    const api = {
      getPrintConfig: vi.fn().mockResolvedValue(null),
      setPrintConfig: vi.fn().mockResolvedValue({ success: true }),
      testPrint: vi.fn().mockResolvedValue({ ok: true }),
    };
    // @ts-expect-error test injection
    window.electronAPI = api;

    render(<PrinterSettingsPanel />);
    fireEvent.click(await screen.findByRole('button', { name: /wired/i }));
    fireEvent.change(screen.getByLabelText(/printer name/i), { target: { value: 'EPSON TM-T82' } });
    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() =>
      expect(api.setPrintConfig).toHaveBeenCalledWith({ connectionType: 'wired', printerName: 'EPSON TM-T82' })
    );
  });
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/tests/unit/components/PrinterSettingsPanel.test.tsx`
Expected: FAIL — panel still sends a bare IP string and has no wired controls.

- [ ] **Step 3: Implement the adaptive panel**

Replace the body of `src/components/admin/PrinterSettingsPanel.tsx`:

```tsx
'use client';

import { useEffect, useState } from 'react';
import { useToast } from '@/components/ui/ToastProvider';

type ConnectionType = 'wireless' | 'wired';

interface PrintConfig {
  connectionType: ConnectionType;
  ip?: string;
  printerName?: string;
}

interface PrintApi {
  getPrintConfig: () => Promise<PrintConfig | null>;
  setPrintConfig: (config: PrintConfig) => Promise<{ success: boolean; data?: PrintConfig; error?: string }>;
  testPrint: (config: PrintConfig) => Promise<{ ok: boolean; error?: string }>;
}

export default function PrinterSettingsPanel() {
  const { push } = useToast();
  const [connectionType, setConnectionType] = useState<ConnectionType>('wireless');
  const [ip, setIp] = useState('');
  const [printerName, setPrinterName] = useState('');
  const [visible, setVisible] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const api = (window as unknown as { electronAPI?: PrintApi }).electronAPI;
    if (!api) return;
    setVisible(true);
    api.getPrintConfig().then((cfg) => {
      if (!cfg) return;
      setConnectionType(cfg.connectionType);
      if (cfg.ip) setIp(cfg.ip);
      if (cfg.printerName) setPrinterName(cfg.printerName);
    });
  }, []);

  if (!visible) return null;

  const api = () => (window as unknown as { electronAPI: PrintApi }).electronAPI;
  const buildConfig = (): PrintConfig =>
    connectionType === 'wired'
      ? { connectionType: 'wired', printerName: printerName.trim() }
      : { connectionType: 'wireless', ip: ip.trim() };
  const ready = connectionType === 'wired' ? printerName.trim().length > 0 : ip.trim().length > 0;

  const save = async () => {
    setSaving(true);
    try {
      const res = await api().setPrintConfig(buildConfig());
      if (res.success) push('Printer settings saved.', 'success');
      else push(res.error ?? 'Failed to save printer settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  const testPrint = async () => {
    const res = await api().testPrint(buildConfig());
    if (res.ok) push('Test slip sent to printer.', 'success');
    else push(res.error ?? 'Test print failed', 'error');
  };

  return (
    <div className="mt-8 rounded-2xl border border-gray-100 bg-white p-6">
      <h2 className="text-sm font-black uppercase tracking-widest text-gray-500">Thermal Printer</h2>
      <p className="mt-1 text-xs text-gray-500">
        Wireless: an Epson network printer on the same router. Wired: a USB printer installed on this PC.
      </p>

      <div className="mt-4 flex gap-2">
        <button
          type="button"
          onClick={() => setConnectionType('wireless')}
          aria-pressed={connectionType === 'wireless'}
          className={`rounded-xl px-4 py-2 text-[10px] font-black uppercase tracking-widest ${connectionType === 'wireless' ? 'bg-blue-500 text-white' : 'border border-gray-200 text-gray-700'}`}
        >
          Wireless
        </button>
        <button
          type="button"
          onClick={() => setConnectionType('wired')}
          aria-pressed={connectionType === 'wired'}
          className={`rounded-xl px-4 py-2 text-[10px] font-black uppercase tracking-widest ${connectionType === 'wired' ? 'bg-blue-500 text-white' : 'border border-gray-200 text-gray-700'}`}
        >
          Wired
        </button>
      </div>

      {connectionType === 'wireless' ? (
        <>
          <label className="mt-4 block text-sm font-bold text-gray-700" htmlFor="printer-ip">Printer IP</label>
          <input
            id="printer-ip"
            type="text"
            value={ip}
            onChange={(e) => setIp(e.target.value)}
            placeholder="192.168.1.50"
            className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
          />
        </>
      ) : (
        <>
          <label className="mt-4 block text-sm font-bold text-gray-700" htmlFor="printer-name">Printer name</label>
          <input
            id="printer-name"
            type="text"
            value={printerName}
            onChange={(e) => setPrinterName(e.target.value)}
            placeholder="e.g. EPSON TM-T82"
            className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
          />
          <p className="mt-1 text-[11px] text-gray-400">
            Must match the printer exactly as it appears in Windows Settings › Printers.
          </p>
        </>
      )}

      <div className="mt-4 flex gap-2">
        <button
          type="button"
          onClick={save}
          disabled={saving || !ready}
          className="rounded-xl bg-blue-500 px-5 py-2 text-[10px] font-black uppercase tracking-widest text-white hover:bg-blue-600 disabled:opacity-50"
        >
          Save
        </button>
        <button
          type="button"
          onClick={testPrint}
          disabled={!ready}
          className="rounded-xl border border-gray-200 px-5 py-2 text-[10px] font-black uppercase tracking-widest text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          Test Print
        </button>
      </div>
    </div>
  );
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/tests/unit/components/PrinterSettingsPanel.test.tsx src/tests/unit/components/PrinterSettingsTab.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/admin/PrinterSettingsPanel.tsx src/tests/unit/components/PrinterSettingsPanel.test.tsx
git commit -m "feat(printer): wireless/wired connection selector in settings"
```

---

### Task 4: Add the Electron driver dependency + build packaging

**Files:**
- Modify: `package.json:34-54` (dependencies) and `:98-101` (asarUnpack)

**Interfaces:** none.

- [ ] **Step 1: Add the dependency**

Run: `npm install @thesusheer/electron-printer` (adds it to `dependencies`; N-API prebuilt — no node-gyp/rebuild required).

- [ ] **Step 2: Unpack the native binary from asar**

In `package.json`, add the driver to `build.asarUnpack` so its `.node` binary is loadable at runtime:

```json
    "asarUnpack": [
      "electron/.next/standalone/**/*",
      "node_modules/@thesusheer/electron-printer/**/*",
      "!**/.env*"
    ],
```

- [ ] **Step 3: Verify a Windows build still assembles**

Run: `npm run electron:build`
Expected: build completes; `release/` contains the installer. (This is a long build — run it once.)

- [ ] **Step 4: Commit**

```bash
git add package.json package-lock.json
git commit -m "build(printer): add @thesusheer/electron-printer driver and unpack native binary"
```

---

### Task 5: Document wired setup + ESC/POS assumption

**Files:**
- Modify: `KNOWN-BUGS.md` (printer section, after the 2026-10-16 printer notes)
- Modify: `src/components/admin/PrinterSettingsPanel.tsx` (already carries inline guidance — no code change needed beyond Task 3)

**Interfaces:** none.

- [ ] **Step 1: Add a note**

Append a short entry under the existing printer section in `KNOWN-BUGS.md`:

```markdown
### Printer: wired (USB) mode — 2026-10-18
- Wireless (TCP 9100) is unchanged; config files holding only `{ ip }` are
  auto-migrated to `{ connectionType: "wireless", ip }`.
- Wired mode prints through the Windows print spooler via `@thesusheer/electron-printer`
  (`interface: "printer:<Name>"`). The printer must be installed in Windows first;
  the name must match exactly.
- Content is Epson-oriented ESC/POS. Non-Epson brands may need a different
  `PrinterTypes` value in `electron/printer/printReceipt.js`.
- Manual hardware check (cannot be automated): Test Print, a bill, and a KOT on
  both a network and a USB printer.
```

- [ ] **Step 2: Commit**

```bash
git add KNOWN-BUGS.md
git commit -m "docs(printer): wired/USB setup and ESC/POS assumption"
```

---

## Self-Review

**Spec coverage (Part D):**
- "Keep the existing wireless (TCP 9100) path exactly as is" → `makePrinter` wireless branch unchanged; `friendlyError` wireless string unchanged (Task 1). ✅
- "Add wired (USB) support as a selectable connection type" → `printer:<Name>` + `@thesusheer/electron-printer` driver (Tasks 1, 4). ✅
- "Settings UI: connection type = Wireless | Wired; fields adapt; Test Print works for both" → Task 3. ✅
- "Both bill and KOT print through whichever connection is configured; ESC/POS content untouched" → only the `printer` object changes (Task 1; `bill.js`/`kot.js` untouched). ✅
- "Restaurant-neutral: connection details from settings/config, not code" → config file only (Tasks 1, 3). ✅
- "Existing wireless setup keeps working with zero behavior change" → legacy `{ ip }` normalization (Task 1, tested). ✅
- "Fallback/error surface: clear message when unreachable (both modes), no silent failures" → `friendlyError` per mode; `printReceipt`/`testPrint` always resolve `{ ok, error }` (Task 1). ✅
- Edge cases: USB name changes / unplugged → wired-unreachable message (Task 1); both configured → `connectionType` selects one (Task 1/3); ESC/POS brand differences → documented assumption (Task 5). ✅

**Type consistency:** `PrintConfig` in the panel (Task 3) matches `normalizePrintConfig` output (Task 1). Preload/IPC signatures (Task 2) match the panel's `PrintApi` (Task 3). `@thesusheer/electron-printer` is `require`d lazily inside `makePrinter` only for the wired branch, so existing wireless tests never load it.

**Open risk (flagged, not a blocker):** electron-builder only bundles prod deps it resolves; if the packaged standalone build drops root `node_modules`, `@thesusheer/electron-printer` must be explicitly added to `build.files`/`asarUnpack` (Task 4 covers asarUnpack; verify on the first real build). Physical printing remains a manual acceptance step.

---

## Verification Criteria (for a `/goal` session)

Success is **behavioral**, not build-green. Each row is a business rule from Spec Part D and the test that proves it. A `/goal` session is done only when every row passes.

| # | Business rule (spec) | Proving test | Command |
|---|----------------------|--------------|---------|
| D1 | An existing wireless config file (`{ ip }` only) still resolves to a working wireless config — zero behavior change | `src/tests/unit/printer/printConfig.test.ts` | `npx vitest run src/tests/unit/printer/printConfig.test.ts` |
| D2 | A wired config resolves to a printer-name config | `src/tests/unit/printer/printConfig.test.ts` | (same file) |
| D3 | An unreachable wireless printer reports the unchanged offline message | `src/tests/unit/printer/printerErrors.test.ts` (Task 6) | `npx vitest run src/tests/unit/printer/printerErrors.test.ts` |
| D4 | An unreachable wired printer reports an actionable message naming the printer | `src/tests/unit/printer/printerErrors.test.ts` (Task 6) | (same file) |
| D5 | No silent failure: printing with no config returns `{ ok: false, error }`, never throws | `src/tests/unit/printer/printerErrors.test.ts` (Task 6) | (same file) |
| D6 | ESC/POS content (bill + KOT) is unchanged | `src/tests/unit/printer/electronPrint.test.ts` | `npx vitest run src/tests/unit/printer/electronPrint.test.ts` |
| D7 | Settings UI drives both modes and both buttons | `src/tests/unit/components/PrinterSettingsPanel.test.tsx` | `npx vitest run src/tests/unit/components/PrinterSettingsPanel.test.tsx` |

Manual (cannot be automated — hardware): with a network printer and with a USB printer installed in Windows, Test Print, a bill, and a KOT each print correctly.

`/goal` successCriteria (paste-ready):

> Wireless (TCP 9100) printing is unchanged, including for config files that predate this change; a wired (USB) connection type prints through the Windows spooler; both modes show a clear, mode-specific error when the printer is unreachable and never fail silently; settings let the owner pick the mode and Test Print for both. Proven by tests D1-D7 passing, plus the manual hardware check.

---

### Task 6: Behavioral verification — error surfacing for both modes

**Files:**
- Modify: `electron/printer/printReceipt.js` (export `friendlyError`)
- Test: `src/tests/unit/printer/printerErrors.test.ts` (new)

**Interfaces:**
- Consumes: `friendlyError`, `printReceipt`, `testPrint`.

- [ ] **Step 1: Export `friendlyError`**

In `electron/printer/printReceipt.js`, add `friendlyError` to `module.exports` (it is a pure function of `(cfg, err)`):

```js
module.exports = {
  printReceipt, testPrint, loadPrintConfig, savePrintConfig, validateIp, normalizePrintConfig, friendlyError,
};
```

- [ ] **Step 2: Write the failing test**

Create `src/tests/unit/printer/printerErrors.test.ts`:

```ts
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
});
```

- [ ] **Step 3: Run test to verify it passes**

Run: `npx vitest run src/tests/unit/printer/printerErrors.test.ts`
Expected: PASS. (`printReceipt`/`testPrint` find no config file under the test env because `app.getPath` is unavailable, so `loadPrintConfig()` returns `null` — exactly the "not configured" path being asserted.)

- [ ] **Step 4: Commit**

```bash
git add electron/printer/printReceipt.js src/tests/unit/printer/printerErrors.test.ts
git commit -m "test(printer): mode-specific errors + no silent failure (D3-D5)"
```

---

## Goal Runner — Aggregate Command

```bash
npm run lint && npx vitest run \
  src/tests/unit/printer/printConfig.test.ts \
  src/tests/unit/printer/printerErrors.test.ts \
  src/tests/unit/printer/electronPrint.test.ts \
  src/tests/unit/components/PrinterSettingsPanel.test.tsx
