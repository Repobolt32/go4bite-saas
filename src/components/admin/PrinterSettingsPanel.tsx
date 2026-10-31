'use client';

import { useEffect, useState } from 'react';
import { useToast } from '@/components/ui/ToastProvider';

type ConnectionType = 'wireless' | 'wired';

interface PrintConfig {
  connectionType: ConnectionType;
  ip?: string;
  printerName?: string;
  charsPerLine: number;
}

const WIDTH_OPTIONS = [32, 35, 42, 48] as const;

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
  const [charsPerLine, setCharsPerLine] = useState<number>(48);
  const [visible, setVisible] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const api = (window as unknown as { electronAPI?: PrintApi }).electronAPI;
    if (!api) return;
    setVisible(true);
    api
      .getPrintConfig()
      .then((cfg) => {
        if (!cfg) return;
        setConnectionType(cfg.connectionType === 'wired' ? 'wired' : 'wireless');
        if (cfg.ip) setIp(cfg.ip);
        if (cfg.printerName) setPrinterName(cfg.printerName);
        if (WIDTH_OPTIONS.includes(cfg.charsPerLine as (typeof WIDTH_OPTIONS)[number])) {
          setCharsPerLine(cfg.charsPerLine);
        }
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : 'Failed to load printer settings';
        push(msg, 'error');
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!visible) return null;

  const api = () => (window as unknown as { electronAPI: PrintApi }).electronAPI;
  const buildConfig = (): PrintConfig =>
    connectionType === 'wired'
      ? { connectionType: 'wired', printerName: printerName.trim(), charsPerLine }
      : { connectionType: 'wireless', ip: ip.trim(), charsPerLine };
  const ready = connectionType === 'wired' ? printerName.trim().length > 0 : ip.trim().length > 0;

  const save = async () => {
    setSaving(true);
    try {
      const res = await api().setPrintConfig(buildConfig());
      if (res.success) push('Printer settings saved.', 'success');
      else push(res.error ?? 'Failed to save printer settings', 'error');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to save printer settings';
      push(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const testPrint = async () => {
    try {
      const res = await api().testPrint(buildConfig());
      if (res.ok) push('Test slip sent to printer.', 'success');
      else push(res.error ?? 'Test print failed', 'error');
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Test print failed';
      push(msg, 'error');
    }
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

      <label className="mt-4 block text-sm font-bold text-gray-700" htmlFor="printer-width">Characters per line</label>
      <select
        id="printer-width"
        value={charsPerLine}
        onChange={(e) => setCharsPerLine(Number(e.target.value))}
        className="mt-1 w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
      >
        {WIDTH_OPTIONS.map((width) => (
          <option key={width} value={width}>{width} characters</option>
        ))}
      </select>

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
