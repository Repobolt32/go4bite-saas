import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: vi.fn() }),
}));

import PrinterSettingsTab from '@/components/admin/PrinterSettingsTab';

beforeEach(() => {
  // @ts-expect-error cleanup injected global
  delete window.electronAPI;
});

describe('PrinterSettingsTab', () => {
  it('shows a desktop-app hint outside Electron', async () => {
    render(<PrinterSettingsTab />);
    await waitFor(() =>
      expect(screen.getByText(/available in the restaurant desktop app/i)).toBeInTheDocument()
    );
    expect(screen.queryByLabelText(/printer ip/i)).not.toBeInTheDocument();
  });

  it('renders the real panel inside Electron', async () => {
    // @ts-expect-error test injection
    window.electronAPI = {
      getPrintConfig: vi.fn().mockResolvedValue({ connectionType: 'wireless', ip: '192.168.1.50' }),
      setPrintConfig: vi.fn(),
      testPrint: vi.fn(),
    };
    render(<PrinterSettingsTab />);
    await waitFor(() =>
      expect(screen.getByLabelText(/printer ip/i)).toHaveValue('192.168.1.50')
    );
  });
});
