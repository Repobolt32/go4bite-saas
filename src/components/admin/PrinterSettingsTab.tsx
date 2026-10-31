'use client';

import { useEffect, useState } from 'react';
import PrinterSettingsPanel from './PrinterSettingsPanel';

export default function PrinterSettingsTab() {
  const [isDesktop, setIsDesktop] = useState<boolean | null>(null);

  useEffect(() => {
    setIsDesktop(Boolean((window as unknown as { electronAPI?: unknown }).electronAPI));
  }, []);

  if (isDesktop === null) return null;

  if (!isDesktop) {
    return (
      <div className="mt-8 rounded-2xl border border-gray-100 bg-white p-6">
        <h2 className="text-sm font-black uppercase tracking-widest text-gray-500">Thermal Printer</h2>
        <p className="mt-1 text-xs text-gray-500">
          Printer setup is available in the restaurant desktop app. Install it on the billing PC to
          connect a thermal printer.
        </p>
      </div>
    );
  }

  return <PrinterSettingsPanel />;
}
