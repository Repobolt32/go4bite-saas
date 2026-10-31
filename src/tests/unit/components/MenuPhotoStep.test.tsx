import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const draft = vi.fn();
vi.mock('@/app/actions/menuImportActions', () => ({ extractMenuDraft: (...a: unknown[]) => draft(...a) }));

import MenuPhotoStep from '@/components/setup/MenuPhotoStep';

function fileList(names: string[]): FileList {
  const files = names.map(n => new File(['x'], n, { type: 'image/jpeg' }));
  return Object.assign(files, { item: (i: number) => files[i] ?? null }) as unknown as FileList;
}

describe('MenuPhotoStep', () => {
  beforeEach(() => vi.clearAllMocks());

  it('extracts a draft and hands it to onExtract', async () => {
    draft.mockResolvedValue({ success: true, data: [{ name: 'Idli', price: 90, category: 'Starters', isVeg: true }] });
    const onExtract = vi.fn();
    render(<MenuPhotoStep token="tok" onExtract={onExtract} />);
    fireEvent.change(screen.getByLabelText(/menu photos/i), { target: { fileList: fileList(['menu1.jpg']) } } as unknown as EventTarget & { fileList: FileList });
    fireEvent.click(screen.getByRole('button', { name: /read menu/i }));
    await waitFor(() => expect(onExtract).toHaveBeenCalledWith([{ name: 'Idli', price: 90, category: 'Starters', isVeg: true }]));
  });

  it('shows the action error', async () => {
    draft.mockResolvedValue({ success: false, error: 'GEMINI_API_KEY is not set on this machine.' });
    render(<MenuPhotoStep token="tok" onExtract={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/menu photos/i), { target: { fileList: fileList(['m.jpg']) } } as unknown as EventTarget & { fileList: FileList });
    fireEvent.click(screen.getByRole('button', { name: /read menu/i }));
    expect(await screen.findByText(/GEMINI_API_KEY/i)).toBeInTheDocument();
  });

  it('rejects more than 4 files client-side', async () => {
    render(<MenuPhotoStep token="tok" onExtract={vi.fn()} />);
    fireEvent.change(screen.getByLabelText(/menu photos/i), { target: { fileList: fileList(['1.jpg', '2.jpg', '3.jpg', '4.jpg', '5.jpg']) } } as unknown as EventTarget & { fileList: FileList });
    expect(await screen.findByText(/up to 4/i)).toBeInTheDocument();
    expect(draft).not.toHaveBeenCalled();
  });
});
