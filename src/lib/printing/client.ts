import { getOrderForPrint } from '@/app/actions/printActions';

export type PrintKind = 'kot' | 'bill';

export interface PrintResult {
  ok: boolean;
  error?: string;
}

export const PRINT_SKIPPED = 'PRINT_SKIPPED_NO_ELECTRON';

interface ElectronPrintApi {
  printReceipt: (kind: PrintKind, dto: unknown) => Promise<PrintResult>;
}

function getPrintApi(): ElectronPrintApi | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { electronAPI?: ElectronPrintApi }).electronAPI ?? null;
}

export function canPrint(): boolean {
  return getPrintApi() !== null;
}

export async function printReceipt(kind: PrintKind, orderId: string): Promise<PrintResult> {
  const api = getPrintApi();
  if (!api) return { ok: false, error: PRINT_SKIPPED };

  const dtoResult = await getOrderForPrint(orderId);
  if (!dtoResult.success) {
    return { ok: false, error: dtoResult.error ?? 'Could not load order for printing' };
  }
  return api.printReceipt(kind, dtoResult.data);
}
