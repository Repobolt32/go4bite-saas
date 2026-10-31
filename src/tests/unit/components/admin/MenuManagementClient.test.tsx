import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('framer-motion', () => ({
  motion: {
    div: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => <div {...props}>{children}</div>,
  },
  AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('next/image', () => ({
  default: (props: Record<string, unknown>) => {
    return React.createElement('img', props as React.ImgHTMLAttributes<HTMLImageElement>);
  },
}));

const toastPush = vi.fn();
vi.mock('@/components/ui/ToastProvider', () => ({
  useToast: () => ({ push: toastPush }),
}));

const adminMocks = vi.hoisted(() => ({
  addMenuItem: vi.fn().mockResolvedValue({ success: true, data: { id: 'new-id', name: 'New Dish', price: 100, category: 'Main Course', is_available: true, tags: [] } }),
  updateMenuItem: vi.fn().mockResolvedValue({ success: true, data: {} }),
  deleteMenuItem: vi.fn().mockResolvedValue({ success: true }),
  toggleItemAvailability: vi.fn().mockResolvedValue({ success: true }),
  updateItemPrice: vi.fn().mockResolvedValue({ success: true }),
  uploadDishImage: vi.fn().mockResolvedValue({ success: true, url: 'https://example.com/img.jpg' }),
  createCategory: vi.fn().mockResolvedValue({ success: true, data: { id: 'cat-new', name: 'Desserts', display_order: 3, is_active: true } }),
  updateCategory: vi.fn().mockResolvedValue({ success: true, data: { id: 'cat-1', name: 'Renamed', display_order: 1, is_active: true } }),
  reorderCategory: vi.fn().mockResolvedValue({ success: true }),
  toggleCategoryActive: vi.fn().mockResolvedValue({ success: true }),
  deleteCategory: vi.fn().mockResolvedValue({ success: true }),
  toggleMenuItemFeatured: vi.fn().mockResolvedValue({ success: true, data: {} }),
}));

vi.mock('@/app/actions/adminActions', () => adminMocks);

const settingsMocks = vi.hoisted(() => ({
  getAppSettings: vi.fn().mockResolvedValue({ success: true, data: { max_delivery_radius: 10 } }),
  updateAppSettings: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('@/app/actions/settingsActions', () => settingsMocks);

import MenuManagementClient from '@/components/admin/MenuManagementClient';
import MenuItemFormModal from '@/components/admin/MenuItemFormModal';
import PriceEditCell from '@/components/admin/PriceEditCell';
import type { MenuItem, CategoryData } from '@/types/menu';

const categories: CategoryData[] = [
  { id: 'cat-1', name: 'Main Course', display_order: 1, is_active: true },
  { id: 'cat-2', name: 'Breads', display_order: 2, is_active: true },
];

const mockItem: MenuItem = {
  id: 'item-1',
  name: 'Butter Chicken',
  price: 350,
  category: 'Main Course',
  category_id: 'cat-1',
  image_url: 'https://images.unsplash.com/photo-123',
  tags: ['Recommended'],
  is_available: true,
};

describe('PriceEditCell', () => {
  it('renders price and Update Price button when not editing', () => {
    render(
      <PriceEditCell
        editing={false}
        loading={false}
        initialPrice="350"
        onStartEdit={vi.fn()}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(screen.getByText('Rs 350')).toBeInTheDocument();
    expect(screen.getByText('Update Price')).toBeInTheDocument();
  });

  it('enters editing mode and shows input with initial price', () => {
    const onStartEdit = vi.fn();
    const { rerender } = render(
      <PriceEditCell editing={false} loading={false} initialPrice="350" onStartEdit={onStartEdit} onSave={vi.fn()} onCancel={vi.fn()} />
    );
    fireEvent.click(screen.getByText('Update Price'));
    expect(onStartEdit).toHaveBeenCalledTimes(1);
    rerender(<PriceEditCell editing={true} loading={false} initialPrice="350" onStartEdit={vi.fn()} onSave={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByDisplayValue('350')).toBeInTheDocument();
  });

  it('calls onSave with edited price and onCancel', () => {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    render(<PriceEditCell editing={true} loading={false} initialPrice="350" onStartEdit={vi.fn()} onSave={onSave} onCancel={onCancel} />);
    const input = screen.getByDisplayValue('350') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '400' } });
    fireEvent.click(screen.getAllByRole('button')[0]); // Save
    expect(onSave).toHaveBeenCalledWith('400');
    fireEvent.click(screen.getAllByRole('button')[1]); // Cancel
    expect(onCancel).toHaveBeenCalled();
  });

  it('disables Save while loading', () => {
    render(<PriceEditCell editing={true} loading={true} initialPrice="350" onStartEdit={vi.fn()} onSave={vi.fn()} onCancel={vi.fn()} />);
    const saveBtn = screen.getAllByRole('button')[0] as HTMLButtonElement;
    expect(saveBtn).toBeDisabled();
  });
});

describe('MenuItemFormModal', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders and submits form with formData', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    render(
      <MenuItemFormModal
        isOpen={true}
        mode="add"
        initialItem={null}
        categories={categories}
        onClose={onClose}
        onSubmit={onSubmit}
        push={vi.fn()}
      />
    );
    expect(screen.getByText('Add New Dish')).toBeInTheDocument();
    const nameInput = screen.getByLabelText(/Dish Name/i) as HTMLInputElement;
    const priceInput = screen.getByLabelText(/Price \(Rs\)/i) as HTMLInputElement;
    const categorySelect = screen.getByLabelText(/Category/i) as HTMLSelectElement;
    fireEvent.change(nameInput, { target: { value: 'Garlic Naan' } });
    fireEvent.change(priceInput, { target: { value: '120' } });
    fireEvent.change(categorySelect, { target: { value: 'cat-2' } });
    const urlInput = screen.getByLabelText(/Image/i) as HTMLInputElement;
    fireEvent.change(urlInput, { target: { value: 'https://images.unsplash.com/photo-999' } });
    const submitBtn = screen.getByText('Create Dish');
    fireEvent.click(submitBtn);
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Garlic Naan', price: '120', category_id: 'cat-2', category: 'Breads' })
    );
  });

  it('disables submit while submitting', async () => {
    let resolveSubmit: (v: boolean) => void = () => {};
    const onSubmit = vi.fn().mockImplementation(() => new Promise<boolean>((r) => { resolveSubmit = r; }));
    render(
      <MenuItemFormModal
        isOpen={true}
        mode="add"
        initialItem={null}
        categories={categories}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        push={vi.fn()}
      />
    );
    fireEvent.change(screen.getByLabelText(/Dish Name/i), { target: { value: 'Test' } });
    fireEvent.change(screen.getByLabelText(/Price \(Rs\)/i), { target: { value: '50' } });
    fireEvent.change(screen.getByLabelText(/Category/i), { target: { value: 'cat-1' } });
    fireEvent.change(screen.getByPlaceholderText(/Paste URL/i), { target: { value: 'https://example.com/img.jpg' } });
    const submitBtn = screen.getByRole('button', { name: /Create Dish/i }) as HTMLButtonElement;
    fireEvent.click(submitBtn);
    await waitFor(() => expect(submitBtn).toBeDisabled());
    resolveSubmit(true);
    await waitFor(() => expect(submitBtn).not.toBeDisabled());
  });

  it('pre-fills fields in edit mode', () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    render(
      <MenuItemFormModal
        isOpen={true}
        mode="edit"
        initialItem={mockItem}
        categories={categories}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        push={vi.fn()}
      />
    );
    expect(screen.getByDisplayValue('Butter Chicken')).toBeInTheDocument();
    expect(screen.getByDisplayValue('350')).toBeInTheDocument();
  });
});

describe('MenuManagementClient integration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    toastPush.mockClear();
    adminMocks.addMenuItem.mockResolvedValue({ success: true, data: { id: 'new-id', name: 'Paneer Tikka', price: 200, category: 'Main Course', category_id: 'cat-1', is_available: true, tags: [] } });
    adminMocks.updateItemPrice.mockResolvedValue({ success: true });
  });

  it('price edit updates displayed price after save', async () => {
    render(<MenuManagementClient initialItems={[mockItem]} categories={categories} />);
    expect(screen.getByText('Rs 350')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Update Price'));
    const input = await screen.findByDisplayValue('350');
    fireEvent.change(input, { target: { value: '400' } });
    // Save is the first button in the editing cell (bg-primary)
    const editingContainer = input.closest('div')!.parentElement!;
    const saveBtn = editingContainer.querySelector('button.bg-primary') as HTMLButtonElement;
    expect(saveBtn).not.toBeNull();
    fireEvent.click(saveBtn);
    await waitFor(() => expect(adminMocks.updateItemPrice).toHaveBeenCalledWith('item-1', 400));
    await waitFor(() => expect(screen.getByText('Rs 400')).toBeInTheDocument());
  });

  it('form modal submit calls addMenuItem with parsed price', async () => {
    render(<MenuManagementClient initialItems={[mockItem]} categories={categories} />);
    fireEvent.click(screen.getByText('Add New Dish'));
    const nameInput = await screen.findByLabelText(/Dish Name/i);
    fireEvent.change(nameInput, { target: { value: 'Paneer Tikka' } });
    fireEvent.change(screen.getByLabelText(/Price \(Rs\)/i), { target: { value: '200' } });
    fireEvent.change(screen.getByLabelText(/^Category$/i), { target: { value: 'cat-1' } });
    const urlInput = screen.getByLabelText(/Image/i);
    fireEvent.change(urlInput, { target: { value: 'https://images.unsplash.com/photo-888' } });
    fireEvent.click(screen.getByText('Create Dish'));
    await waitFor(() => expect(adminMocks.addMenuItem).toHaveBeenCalled());
    expect(adminMocks.addMenuItem).toHaveBeenCalledWith(expect.objectContaining({ name: 'Paneer Tikka', price: 200, category: 'Main Course' }));
  });

  it('saves the delivery radius from the compact card', async () => {
    render(<MenuManagementClient initialItems={[mockItem]} categories={categories} />);
    const radiusInput = await screen.findByLabelText(/Maximum Delivery Radius/i);
    fireEvent.change(radiusInput, { target: { value: '7' } });
    fireEvent.click(screen.getByText('Save Radius'));
    await waitFor(() => expect(settingsMocks.updateAppSettings).toHaveBeenCalledWith({ max_delivery_radius: 7 }));
  });

  it('creates a category and renders its section without reload', async () => {
    render(<MenuManagementClient initialItems={[mockItem]} categories={categories} />);
    fireEvent.click(screen.getByRole('button', { name: /new category/i }));
    fireEvent.change(await screen.findByLabelText(/Category Name/i), { target: { value: 'Desserts' } });
    fireEvent.click(screen.getByRole('button', { name: /create category/i }));
    await waitFor(() => expect(adminMocks.createCategory).toHaveBeenCalledWith('Desserts'));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Desserts' })).toBeInTheDocument());
    expect(screen.queryByLabelText(/Category Name/i)).not.toBeInTheDocument();
  });

  it('renames a category in place', async () => {
    adminMocks.updateCategory.mockResolvedValueOnce({ success: true, data: { id: 'cat-1', name: 'Mains', display_order: 1, is_active: true } });
    render(<MenuManagementClient initialItems={[mockItem]} categories={categories} />);
    fireEvent.click(screen.getByRole('button', { name: /rename Main Course/i }));
    fireEvent.change(await screen.findByLabelText(/Category Name/i), { target: { value: 'Mains' } });
    fireEvent.click(screen.getByRole('button', { name: /save category/i }));
    await waitFor(() => expect(adminMocks.updateCategory).toHaveBeenCalledWith('cat-1', 'Mains'));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Mains' })).toBeInTheDocument());
  });

  it('warns with the dish count and moves dishes to Uncategorized on delete', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<MenuManagementClient initialItems={[mockItem]} categories={categories} />);
    fireEvent.click(screen.getByRole('button', { name: /delete category Main Course/i }));
    await waitFor(() => expect(adminMocks.deleteCategory).toHaveBeenCalledWith('cat-1'));
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('1 dish'));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Uncategorized' })).toBeInTheDocument());
    confirmSpy.mockRestore();
  });

  it('features a dish and calls toggleMenuItemFeatured optimistically', async () => {
    const featureItem: MenuItem = { ...mockItem, id: 'item-2', name: 'Jeera Rice', category_id: 'cat-2', category: 'Breads', tags: [] };
    render(<MenuManagementClient initialItems={[featureItem]} categories={categories} />);
    fireEvent.click(screen.getByRole('button', { name: /feature Jeera Rice on Home/i }));
    await waitFor(() => expect(adminMocks.toggleMenuItemFeatured).toHaveBeenCalledWith('item-2', true));
  });

  it('hard-deletes a dish and removes it from the grid', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<MenuManagementClient initialItems={[mockItem]} categories={categories} />);
    fireEvent.click(screen.getByRole('button', { name: /delete Butter Chicken/i }));
    await waitFor(() => expect(adminMocks.deleteMenuItem).toHaveBeenCalledWith('item-1'));
    await waitFor(() => expect(screen.queryByText('Butter Chicken')).not.toBeInTheDocument());
    confirmSpy.mockRestore();
  });

  it('keeps the section and calls nothing when category deletion is cancelled', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<MenuManagementClient initialItems={[mockItem]} categories={categories} />);
    fireEvent.click(screen.getByRole('button', { name: /delete category Main Course/i }));
    expect(adminMocks.deleteCategory).not.toHaveBeenCalled();
    expect(screen.getByRole('heading', { name: 'Main Course' })).toBeInTheDocument();
    confirmSpy.mockRestore();
  });

  it('keeps the dish when delete is cancelled', () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<MenuManagementClient initialItems={[mockItem]} categories={categories} />);
    fireEvent.click(screen.getByRole('button', { name: /delete Butter Chicken/i }));
    expect(adminMocks.deleteMenuItem).not.toHaveBeenCalled();
    expect(screen.getByText('Butter Chicken')).toBeInTheDocument();
    confirmSpy.mockRestore();
  });

  it('rolls the star back when the featured action fails', async () => {
    adminMocks.toggleMenuItemFeatured.mockResolvedValueOnce({ success: false, error: 'nope' });
    const featureItem: MenuItem = { ...mockItem, tags: [] };
    render(<MenuManagementClient initialItems={[featureItem]} categories={categories} />);
    fireEvent.click(screen.getByRole('button', { name: /feature Butter Chicken on Home/i }));
    await waitFor(() => expect(adminMocks.toggleMenuItemFeatured).toHaveBeenCalledWith('item-1', true));
    await waitFor(() => expect(screen.getByRole('button', { name: /feature Butter Chicken on Home/i })).toBeInTheDocument());
  });

  it('shows an Uncategorized section for a dish with no category', async () => {
    const orphan: MenuItem = { ...mockItem, id: 'item-9', name: 'Mystery Dish', category_id: undefined, category: 'Other' };
    render(<MenuManagementClient initialItems={[orphan]} categories={categories} />);
    expect(await screen.findByRole('heading', { name: 'Uncategorized' })).toBeInTheDocument();
    expect(screen.getByText('Mystery Dish')).toBeInTheDocument();
  });

  it('moves dishes into Uncategorized when the last category is deleted', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<MenuManagementClient initialItems={[mockItem]} categories={[categories[0]]} />);
    fireEvent.click(screen.getByRole('button', { name: /delete category Main Course/i }));
    await waitFor(() => expect(adminMocks.deleteCategory).toHaveBeenCalledWith('cat-1'));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Uncategorized' })).toBeInTheDocument());
    expect(screen.getByText('Butter Chicken')).toBeInTheDocument();
    confirmSpy.mockRestore();
  });
});

