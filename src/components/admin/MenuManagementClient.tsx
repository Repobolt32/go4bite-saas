'use client';

import { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import Image from 'next/image';
import {
  Save,
  ChefHat,
  Eye,
  EyeOff,
  TrendingUp,
  Plus,
  Trash2,
  Edit2,
  Loader2,
  FolderPlus,
  Star,
  ArrowUp,
  ArrowDown,
} from 'lucide-react';
import {
  addMenuItem,
  updateMenuItem,
  deleteMenuItem,
  toggleItemAvailability,
  updateItemPrice,
  toggleMenuItemFeatured,
  createCategory,
  updateCategory,
  reorderCategory,
  toggleCategoryActive,
  deleteCategory,
} from '@/app/actions/adminActions';
import { MenuItem, Category, CategoryData } from '@/types/menu';
import { useToast } from '@/components/ui/ToastProvider';
import { canOptimizeImageSrc } from '@/lib/imageOptimization';
import MenuItemFormModal, { MenuFormState } from './MenuItemFormModal';
import PriceEditCell from './PriceEditCell';
import CategoryFormModal from './CategoryFormModal';
import DishRatingsPanel from './DishRatingsPanel';
import type { DishRatingBreakdownRow } from '@/types/ratings';

export default function MenuManagementClient({
  initialItems,
  categories,
  ratingBreakdown = [],
  ratingThreshold = 3,
}: {
  initialItems: MenuItem[];
  categories: CategoryData[];
  ratingBreakdown?: DishRatingBreakdownRow[];
  ratingThreshold?: number;
}) {
  const { push } = useToast();
  const [items, setItems] = useState<MenuItem[]>(initialItems);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [loading, setLoading] = useState<string | null>(null);

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalMode, setModalMode] = useState<'add' | 'edit'>('add');
  const [selectedItem, setSelectedItem] = useState<MenuItem | null>(null);

  // Category management (local so mutations reflect without reload)
  const [cats, setCats] = useState<CategoryData[]>(categories);
  const [isCategoryModalOpen, setIsCategoryModalOpen] = useState(false);
  const [categoryModalMode, setCategoryModalMode] = useState<'create' | 'edit'>('create');
  const [editingCategory, setEditingCategory] = useState<CategoryData | null>(null);

  // Delivery Radius Settings
  const [radius, setRadius] = useState(10);
  const [radiusLoading, setRadiusLoading] = useState(false);

  useEffect(() => {
    const init = async () => {
      const { getAppSettings } = await import('@/app/actions/settingsActions');
      const res = await getAppSettings();
      if (res.success && res.data) {
        setRadius(res.data.max_delivery_radius ?? 10);
      }
    };
    init();
  }, []);

  const handleUpdateRadius = async () => {
    setRadiusLoading(true);
    const { updateAppSettings } = await import('@/app/actions/settingsActions');
    const result = await updateAppSettings({ max_delivery_radius: radius });
    if (!result.success) {
      push('Failed to update radius: ' + result.error, 'error');
    } else {
      push('Delivery radius updated successfully!', 'success');
    }
    setRadiusLoading(false);
  };

  const handleOpenAddModal = () => {
    setModalMode('add');
    setSelectedItem(null);
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (item: MenuItem) => {
    setModalMode('edit');
    setSelectedItem(item);
    setIsModalOpen(true);
  };

  const handleOpenCreateCategory = () => {
    setCategoryModalMode('create');
    setEditingCategory(null);
    setIsCategoryModalOpen(true);
  };

  const handleOpenEditCategory = (cat: CategoryData) => {
    setCategoryModalMode('edit');
    setEditingCategory(cat);
    setIsCategoryModalOpen(true);
  };

  const handleCategorySubmit = async (name: string): Promise<boolean> => {
    if (categoryModalMode === 'edit' && editingCategory) {
      const result = await updateCategory(editingCategory.id, name);
      if (!result.success) {
        push('Failed to rename category: ' + result.error, 'error');
        return false;
      }
      // Use the server-normalized name (trimmed/NFC), not the raw input.
      const savedName = (result.data as { name?: string } | null)?.name ?? name;
      setCats(prev => prev.map(c => c.id === editingCategory.id ? { ...c, name: savedName } : c));
      setItems(prev => prev.map(i => i.category_id === editingCategory.id ? { ...i, category: savedName as Category } : i));
      setIsCategoryModalOpen(false);
      setEditingCategory(null);
      push('Category renamed!', 'success');
      return true;
    }
    const result = await createCategory(name);
    if (!result.success) {
      push('Failed to create category: ' + result.error, 'error');
      return false;
    }
    if (result.data) setCats(prev => [...prev, result.data as CategoryData]);
    setIsCategoryModalOpen(false);
    push('Category created!', 'success');
    return true;
  };

  const handleReorderCategory = async (cat: CategoryData, direction: 'up' | 'down') => {
    const ordered = [...cats].sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
    const index = ordered.findIndex(c => c.id === cat.id);
    const swapIndex = direction === 'up' ? index - 1 : index + 1;
    if (index === -1 || swapIndex < 0 || swapIndex >= ordered.length) return;
    const a = ordered[index];
    const b = ordered[swapIndex];
    const result = await reorderCategory(cat.id, direction);
    if (!result.success) {
      push('Failed to reorder category: ' + result.error, 'error');
      return;
    }
    // Optimistic swap, then overwrite with the server's canonical 1..n orders
    // (the server renormalizes, so its answer wins on ties/stale local state).
    setCats(prev => prev.map(c =>
      c.id === a.id ? { ...c, display_order: b.display_order }
      : c.id === b.id ? { ...c, display_order: a.display_order }
      : c
    ));
    const serverOrders = Array.isArray(result.data)
      ? (result.data as { id: string; display_order: number }[])
      : [];
    if (serverOrders.length > 0) {
      const orderMap = new Map(serverOrders.map(row => [row.id, row.display_order]));
      setCats(prev => prev.map(c => orderMap.has(c.id) ? { ...c, display_order: orderMap.get(c.id)! } : c));
    }
  };

  const handleToggleCategoryActive = async (cat: CategoryData) => {
    const next = !cat.is_active;
    setCats(prev => prev.map(c => c.id === cat.id ? { ...c, is_active: next } : c));
    const result = await toggleCategoryActive(cat.id, next);
    if (!result.success) {
      push('Failed to update category: ' + result.error, 'error');
      setCats(prev => prev.map(c => c.id === cat.id ? { ...c, is_active: cat.is_active } : c));
    }
  };

  const handleDeleteCategory = async (cat: CategoryData) => {
    const count = items.filter(i => i.category_id === cat.id || i.category === cat.name).length;
    const msg = count > 0
      ? `This category has ${count} dish${count === 1 ? '' : 'es'} — they'll become uncategorized. Delete "${cat.name}"?`
      : `Delete category "${cat.name}"?`;
    if (!confirm(msg)) return;
    const result = await deleteCategory(cat.id);
    if (!result.success) {
      push('Error: ' + result.error, 'error');
      return;
    }
    setCats(prev => prev.filter(c => c.id !== cat.id));
    setItems(prev => prev.map(i =>
      (i.category_id === cat.id || i.category === cat.name)
        ? { ...i, category_id: undefined, category: 'Uncategorized' as Category }
        : i
    ));
    push('Category deleted!', 'success');
  };

  const handleSubmit = async (formData: MenuFormState): Promise<boolean> => {
    setLoading('modal');

    const price = parseFloat(formData.price);
    let result: { success: boolean; data?: unknown; error?: string } | undefined;

    if (modalMode === 'add') {
      const data = {
        name: formData.name,
        price,
        category: formData.category as Category,
        category_id: formData.category_id || undefined,
        image_url: formData.image_url || undefined,
        is_available: formData.is_available,
        is_veg: formData.is_veg,
      };
      result = await addMenuItem(data);
      if (result?.success) {
        if (result.data) setItems(prev => [result!.data as MenuItem, ...prev]);
        setIsModalOpen(false);
        setSelectedItem(null);
        setLoading(null);
        return true;
      }
    } else if (selectedItem) {
      // Delta only: never resend the snapshot captured at modal-open
      // (is_available/tags) — another admin may have starred or toggled the
      // dish meanwhile, and a full-object write would silently revert it.
      const nextCategoryId = formData.category_id || undefined;
      const nextImageUrl = formData.image_url || undefined;
      const updates: {
        name?: string;
        price?: number;
        category?: Category;
        category_id?: string;
        image_url?: string;
        is_veg?: boolean;
      } = {};
      if (formData.name !== selectedItem.name) updates.name = formData.name;
      if (price !== selectedItem.price) updates.price = price;
      if (nextCategoryId !== selectedItem.category_id) {
        updates.category_id = nextCategoryId;
        updates.category = (cats.find(c => c.id === nextCategoryId)?.name || '') as Category;
      }
      if (nextImageUrl !== selectedItem.image_url) updates.image_url = nextImageUrl;
      if (formData.is_veg !== selectedItem.is_veg) updates.is_veg = formData.is_veg;

      if (Object.keys(updates).length === 0) {
        setIsModalOpen(false);
        setSelectedItem(null);
        setLoading(null);
        return true;
      }

      result = await updateMenuItem(selectedItem.id, updates);
      if (result?.success) {
        setItems(prev => prev.map(i => i.id === selectedItem.id ? { ...i, ...updates } : i));
        setIsModalOpen(false);
        setSelectedItem(null);
        setLoading(null);
        return true;
      }
    }

    push('Error: ' + (result?.error ?? 'Something went wrong'), 'error');
    setLoading(null);
    return false;
  };

  const handleDelete = async (id: string) => {
    if (!confirm('Delete this dish permanently? This cannot be undone.')) return;

    setLoading(id);
    const result = await deleteMenuItem(id);
    if (result.success) {
      setItems(prev => prev.filter(i => i.id !== id));
    } else {
      push('Error: ' + result.error, 'error');
    }
    setLoading(null);
  };

  const handleToggleFeatured = async (item: MenuItem) => {
    const isFeatured = item.tags.includes('Most Ordered');
    const next = !isFeatured;
    setItems(prev => prev.map(i => i.id === item.id ? {
      ...i,
      tags: next ? Array.from(new Set([...i.tags, 'Most Ordered'])) : i.tags.filter(t => t !== 'Most Ordered'),
    } : i));
    const result = await toggleMenuItemFeatured(item.id, next);
    if (!result.success) {
      push('Failed to update featured: ' + result.error, 'error');
      setItems(prev => prev.map(i => i.id === item.id ? { ...i, tags: item.tags } : i));
    }
  };

  const handleToggleAvailability = async (id: string, currentStatus: boolean) => {
    setLoading(id);
    // Optimistic Update
    setItems((prev) => prev.map(item => item.id === id ? { ...item, is_available: !currentStatus } : item));

    const result = await toggleItemAvailability(id, !currentStatus);
    if (!result.success) {
      push('Failed to update availability: ' + result.error, 'error');
      // Rollback
      setItems((prev) => prev.map(item => item.id === id ? { ...item, is_available: currentStatus } : item));
    }
    setLoading(null);
  };

  const handlePriceSave = async (id: string, priceStr: string) => {
    const newPrice = parseFloat(priceStr);
    if (isNaN(newPrice)) return;

    setLoading(id);
    const result = await updateItemPrice(id, newPrice);
    if (result.success) {
      setItems((prev) => prev.map(item => item.id === id ? { ...item, price: newPrice } : item));
      setEditingId(null);
    } else {
      push('Failed to update price: ' + result.error, 'error');
    }
    setLoading(null);
  };

  const realCats = [...cats].sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
  const hasOrphans = items.some(i => !i.category_id || !realCats.some(c => c.id === i.category_id));
  const displayCategories: CategoryData[] = realCats.length > 0
    ? (hasOrphans
        ? [...realCats, { id: 'uncategorized', name: 'Uncategorized', display_order: 9999, is_active: true }]
        : realCats)
    : Array.from(new Set(items.map(i => i.category || 'Uncategorized')))
        .map(name => ({ id: name, name, display_order: 0, is_active: true } as CategoryData));

  const groupItems = (cat: CategoryData) =>
    cat.id === 'uncategorized'
      ? items.filter(i => !i.category_id || !realCats.some(c => c.id === i.category_id))
      : items.filter(i => i.category_id === cat.id || i.category === cat.name);

  return (
    <div className="space-y-12 pb-32">
      {/* Menu action cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Card 1 — Add New Dish */}
        <div className="bg-white p-5 md:p-8 rounded-3xl border border-slate-100 shadow-sm flex items-center justify-between gap-6">
          <div>
            <h2 className="text-sm font-black text-slate-400 uppercase tracking-widest">Menu</h2>
            <p className="text-slate-500 text-sm">Add a new dish to your menu.</p>
          </div>
          <div className="flex flex-col sm:flex-row gap-3 shrink-0">
            <button
              onClick={handleOpenCreateCategory}
              className="flex items-center justify-center gap-2 bg-white text-slate-900 border-2 border-slate-200 px-5 py-3 rounded-2xl font-black uppercase tracking-widest text-xs hover:border-slate-300 hover:scale-105 active:scale-95 transition-all"
            >
              <FolderPlus size={18} /> New Category
            </button>
            <button
              onClick={handleOpenAddModal}
              className="flex items-center justify-center gap-2 bg-primary text-white px-6 py-4 md:py-3 rounded-2xl font-black uppercase tracking-widest hover:scale-105 active:scale-95 transition-all shadow-lg shadow-primary/20"
            >
              <Plus size={20} /> Add New Dish
            </button>
          </div>
        </div>

        {/* Card 2 — Delivery Radius */}
        <div className="bg-white p-5 md:p-8 rounded-3xl border border-slate-100 shadow-sm">
          <h2 className="text-sm font-black text-slate-400 uppercase tracking-widest mb-4 flex items-center gap-2">
            <TrendingUp size={16} className="text-primary" />
            Delivery Settings
          </h2>
          <div className="flex flex-col sm:flex-row items-center gap-4">
            <div className="flex-1 w-full">
              <label htmlFor="maxRadius" className="block text-xs font-bold text-slate-500 mb-2">Maximum Delivery Radius (Kilometers)</label>
              <div className="relative">
                <input
                  id="maxRadius"
                  type="number"
                  value={radius}
                  onChange={(e) => setRadius(parseFloat(e.target.value))}
                  className="w-full bg-slate-50 border-2 border-slate-100 rounded-2xl p-4 pl-12 font-black text-slate-900 focus:border-primary outline-none transition-all"
                  placeholder="e.g. 10"
                />
                <span className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 font-bold">KM</span>
              </div>
            </div>
            <button
              onClick={handleUpdateRadius}
              disabled={radiusLoading}
              className="w-full sm:w-auto bg-slate-900 text-white px-8 py-4 rounded-2xl font-black uppercase tracking-widest hover:bg-slate-800 transition-all flex items-center justify-center gap-2"
            >
              {radiusLoading ? <Loader2 className="animate-spin" size={20} /> : <Save size={20} />}
              Save Radius
            </button>
          </div>
        </div>
      </div>

      {/* Ratings Section */}
      <section id="ratings" className="space-y-4">
        <DishRatingsPanel rows={ratingBreakdown} threshold={ratingThreshold} />
      </section>

      {displayCategories.map((cat) => (
        <section key={cat.id} className="space-y-6">
          <div className="flex items-center gap-3 px-2">
            <div className="p-2 bg-primary/10 rounded-xl">
              <ChefHat className="text-primary" size={20} />
            </div>
            <h2 className="font-heading text-xl font-bold tracking-tight text-slate-800 uppercase tracking-widest">{cat.name}</h2>
            <div className="flex-1 h-[1px] bg-slate-100" />
            {cat.id !== 'uncategorized' && (
              <div className="flex items-center gap-1">
                <button onClick={() => handleReorderCategory(cat, 'up')} aria-label={`Move ${cat.name} up`} title="Move up" className="p-2 text-slate-400 hover:text-primary hover:bg-primary/5 rounded-xl transition-all">
                  <ArrowUp size={18} />
                </button>
                <button onClick={() => handleReorderCategory(cat, 'down')} aria-label={`Move ${cat.name} down`} title="Move down" className="p-2 text-slate-400 hover:text-primary hover:bg-primary/5 rounded-xl transition-all">
                  <ArrowDown size={18} />
                </button>
                <button onClick={() => handleOpenEditCategory(cat)} aria-label={`Rename ${cat.name}`} title="Rename" className="p-2 text-slate-400 hover:text-primary hover:bg-primary/5 rounded-xl transition-all">
                  <Edit2 size={18} />
                </button>
                <button onClick={() => handleToggleCategoryActive(cat)} aria-label={cat.is_active ? `Hide ${cat.name}` : `Show ${cat.name}`} title={cat.is_active ? 'Hide' : 'Show'} className={`p-2 rounded-xl transition-all ${cat.is_active ? 'bg-green-50 text-green-600 hover:bg-green-100' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}`}>
                  {cat.is_active ? <Eye size={18} /> : <EyeOff size={18} />}
                </button>
                <button onClick={() => handleDeleteCategory(cat)} aria-label={`Delete category ${cat.name}`} title="Delete" className="p-2 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-xl transition-all">
                  <Trash2 size={18} />
                </button>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
            <AnimatePresence>
              {groupItems(cat).map((item) => (
                  <motion.div
                    layout
                    key={item.id}
                    data-testid="menu-item-card"
                    className={`bg-white rounded-[2rem] md:rounded-[2.5rem] p-4 md:p-6 border border-slate-100 shadow-sm hover:shadow-xl hover:shadow-slate-200/50 transition-all group relative overflow-hidden ${!item.is_available ? 'grayscale opacity-75' : ''
                      }`}
                  >
                    <div className="flex items-start gap-6 relative z-10">
                      {/* Image Preview */}
                      <div className="w-20 h-20 rounded-2xl bg-slate-50 border border-slate-100 overflow-hidden flex-shrink-0 relative group flex items-center justify-center">
                        {item.image_url ? (
                          <Image
                            src={item.image_url}
                            alt={item.name}
                            width={80}
                            height={80}
                            unoptimized={!canOptimizeImageSrc(item.image_url)}
                            className="w-full h-full object-cover transition-transform group-hover:scale-110"
                          />
                        ) : (
                          <div className="w-full h-full flex flex-col items-center justify-center bg-slate-50 text-slate-300 group-hover:bg-slate-100 transition-colors">
                            <ChefHat size={32} strokeWidth={1.5} />
                          </div>
                        )}
                        <button
                          onClick={() => handleOpenEditModal(item)}
                          className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white"
                        >
                          <Edit2 size={16} />
                        </button>
                      </div>

                      <div className="flex-1">
                        <div className="flex items-start justify-between mb-2">
                          <h3 className="font-black text-slate-900 leading-tight">{item.name}</h3>
                          <div className="flex items-center gap-1">
                            <button
                              onClick={() => handleToggleFeatured(item)}
                              className={`p-2 rounded-xl transition-all ${item.tags.includes('Most Ordered') ? 'bg-amber-50 text-amber-500 hover:bg-amber-100' : 'text-slate-400 hover:text-amber-500 hover:bg-amber-50'}`}
                              aria-label={`${item.tags.includes('Most Ordered') ? 'Unfeature' : 'Feature'} ${item.name} on Home`}
                              title={item.tags.includes('Most Ordered') ? 'Remove from Highly Ordered' : 'Feature on Home'}
                            >
                              <Star size={18} fill={item.tags.includes('Most Ordered') ? 'currentColor' : 'none'} />
                            </button>
                            <button
                              onClick={() => handleOpenEditModal(item)}
                              className="p-2 text-slate-400 hover:text-primary hover:bg-primary/5 rounded-xl transition-all"
                              aria-label={`Edit ${item.name}`}
                              title="Edit"
                            >
                              <Edit2 size={18} />
                            </button>
                            <button
                              onClick={() => handleToggleAvailability(item.id, item.is_available)}
                              disabled={loading === item.id}
                              className={`p-2 rounded-xl transition-all ${item.is_available
                                  ? 'bg-green-50 text-green-600 hover:bg-green-100'
                                  : 'bg-red-50 text-red-600 hover:bg-red-100'
                                }`}
                              aria-label={item.is_available ? "Hide from menu" : "Show on menu"}
                              title={item.is_available ? "Hide" : "Show"}
                            >
                              {item.is_available ? <Eye size={18} /> : <EyeOff size={18} />}
                            </button>
                            <button
                              onClick={() => handleDelete(item.id)}
                              className="p-2 text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-xl transition-all"
                              aria-label={`Delete ${item.name}`}
                              title="Delete"
                            >
                              <Trash2 size={18} />
                            </button>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 mb-4">
                          <span
                            data-testid="admin-veg-mark"
                            data-veg={item.is_veg === false ? 'false' : 'true'}
                            className={`mr-2 inline-flex h-3 w-3 items-center justify-center rounded-sm border align-middle ${item.is_veg === false ? 'border-amber-800' : 'border-green-600'}`}
                            aria-label={item.is_veg === false ? 'Non-veg' : 'Veg'}
                          >
                            {item.is_veg === false ? (
                              <span className="h-0 w-0 border-l-[3px] border-r-[3px] border-b-[5px] border-l-transparent border-r-transparent border-b-amber-800" />
                            ) : (
                              <span className="h-1.5 w-1.5 rounded-full bg-green-600" />
                            )}
                          </span>
                          <span className={`text-[10px] font-black uppercase tracking-widest px-2 py-0.5 rounded-md ${item.is_available ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-500'
                            }`}>
                            {item.is_available ? 'In Stock' : 'Hidden'}
                          </span>
                        </div>

                        {/* Price Controls */}
                        <div className="flex items-center gap-3">
                          <PriceEditCell
                            editing={editingId === item.id}
                            loading={loading === item.id}
                            initialPrice={String(item.price)}
                            onStartEdit={() => setEditingId(item.id)}
                            onSave={(price) => handlePriceSave(item.id, price)}
                            onCancel={() => setEditingId(null)}
                          />
                        </div>
                      </div>
                    </div>

                    {/* Background Visual Decoration */}
                    <div className="absolute -bottom-6 -right-6 opacity-[0.03] group-hover:opacity-[0.07] transition-opacity">
                      <TrendingUp size={120} strokeWidth={1} />
                    </div>
                  </motion.div>
                ))}
            </AnimatePresence>
          </div>
        </section>
      ))}
      <CategoryFormModal
        isOpen={isCategoryModalOpen}
        mode={categoryModalMode}
        initialName={editingCategory?.name}
        onClose={() => { setIsCategoryModalOpen(false); setEditingCategory(null); }}
        onSubmit={handleCategorySubmit}
      />
      <MenuItemFormModal
        isOpen={isModalOpen}
        mode={modalMode}
        initialItem={selectedItem}
        categories={cats}
        onClose={() => setIsModalOpen(false)}
        onSubmit={handleSubmit}
        push={push}
      />
    </div>
  );
}
