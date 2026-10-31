import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: vi.fn() }),
}));

import PrinterSettingsPanel from '@/components/admin/PrinterSettingsPanel';

beforeEach(() => {
  // @ts-expect-error cleanup injected global
  delete window.electronAPI;
});

describe('PrinterSettingsPanel', () => {
  it('renders nothing outside Electron', () => {
    const { container } = render(<PrinterSettingsPanel />);
    expect(container).toBeEmptyDOMElement();
  });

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
      expect(api.setPrintConfig).toHaveBeenCalledWith({ connectionType: 'wireless', ip: '192.168.1.60', charsPerLine: 48 })
    );

    fireEvent.click(screen.getByRole('button', { name: /test print/i }));
    await waitFor(() =>
      expect(api.testPrint).toHaveBeenCalledWith({ connectionType: 'wireless', ip: '192.168.1.60', charsPerLine: 48 })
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
    expect(screen.getByLabelText(/printer name/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/printer ip/i)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/printer name/i), { target: { value: 'EPSON TM-T82' } });
    fireEvent.change(screen.getByLabelText(/characters per line/i), { target: { value: '32' } });
    fireEvent.click(screen.getByRole('button', { name: /test print/i }));
    await waitFor(() =>
      expect(api.testPrint).toHaveBeenCalledWith({ connectionType: 'wired', printerName: 'EPSON TM-T82', charsPerLine: 32 })
    );

    fireEvent.click(screen.getByRole('button', { name: /^save$/i }));
    await waitFor(() =>
      expect(api.setPrintConfig).toHaveBeenCalledWith({ connectionType: 'wired', printerName: 'EPSON TM-T82', charsPerLine: 32 })
    );
  });
});
