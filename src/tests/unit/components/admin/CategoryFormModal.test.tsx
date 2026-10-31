import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import CategoryFormModal from '@/components/admin/CategoryFormModal';

describe('CategoryFormModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing when closed', () => {
    render(<CategoryFormModal isOpen={false} mode="create" onClose={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.queryByText('New Category')).not.toBeInTheDocument();
  });

  it('renders the create form when open', () => {
    render(<CategoryFormModal isOpen={true} mode="create" onClose={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByText('New Category')).toBeInTheDocument();
    expect(screen.getByLabelText(/Category Name/i)).toBeInTheDocument();
  });

  it('prefills the name in edit mode', () => {
    render(<CategoryFormModal isOpen={true} mode="edit" initialName="Desserts" onClose={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByText('Rename Category')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Desserts')).toBeInTheDocument();
  });

  it('disables submit while the name is empty and never calls the server', () => {
    const onSubmit = vi.fn();
    render(<CategoryFormModal isOpen={true} mode="create" onClose={vi.fn()} onSubmit={onSubmit} />);
    const submitBtn = screen.getByRole('button', { name: /create category/i });
    expect(submitBtn).toBeDisabled();
    fireEvent.click(submitBtn);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('submits the trimmed name', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    render(<CategoryFormModal isOpen={true} mode="create" onClose={vi.fn()} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Category Name/i), { target: { value: '  Desserts  ' } });
    fireEvent.click(screen.getByRole('button', { name: /create category/i }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith('Desserts'));
  });

  it('stays open and re-enables the button when onSubmit resolves false', async () => {
    const onSubmit = vi.fn().mockResolvedValue(false);
    render(<CategoryFormModal isOpen={true} mode="create" onClose={vi.fn()} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Category Name/i), { target: { value: 'Desserts' } });
    const submitBtn = screen.getByRole('button', { name: /create category/i });
    fireEvent.click(submitBtn);
    await waitFor(() => expect(submitBtn).not.toBeDisabled());
    expect(screen.getByDisplayValue('Desserts')).toBeInTheDocument();
  });

  it('disables submit while submitting', async () => {
    let resolveSubmit: (v: boolean) => void = () => {};
    const onSubmit = vi.fn().mockImplementation(() => new Promise<boolean>((r) => { resolveSubmit = r; }));
    render(<CategoryFormModal isOpen={true} mode="create" onClose={vi.fn()} onSubmit={onSubmit} />);
    fireEvent.change(screen.getByLabelText(/Category Name/i), { target: { value: 'Desserts' } });
    const submitBtn = screen.getByRole('button', { name: /create category/i });
    fireEvent.click(submitBtn);
    await waitFor(() => expect(submitBtn).toBeDisabled());
    resolveSubmit(true);
    await waitFor(() => expect(submitBtn).not.toBeDisabled());
  });
});
