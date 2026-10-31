'use client';

import { useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import Image from 'next/image';
import { X, Plus, Loader2, Image as ImageIcon } from 'lucide-react';
import { uploadDishImage } from '@/app/actions/adminActions';
import { MenuItem, Category, CategoryData } from '@/types/menu';
import { canOptimizeImageSrc } from '@/lib/imageOptimization';

export type MenuFormState = {
  name: string;
  price: string;
  category: Category | '';
  category_id: string;
  image_url: string;
  is_available: boolean;
  is_veg: boolean;
};

type ToastPush = (message: string, type?: 'success' | 'error') => void;

type MenuItemFormModalProps = {
  isOpen: boolean;
  mode: 'add' | 'edit';
  initialItem: MenuItem | null;
  categories: CategoryData[];
  onClose: () => void;
  onSubmit: (formData: MenuFormState) => Promise<boolean>;
  push: ToastPush;
};

const isGalleryUrl = (url: string) => {
  if (!url) return false;
  const galleryPatterns = [
    'pexels.com/photo',
    'unsplash.com/photos',
    'pixabay.com/images',
    'shutterstock.com/image'
  ];
  return galleryPatterns.some(pattern => url.toLowerCase().includes(pattern)) &&
    !/\.(jpg|jpeg|png|webp|avif|gif)/i.test(url.split('?')[0]);
};

const isValidPreviewUrl = (url: string) => {
  if (!url) return false;
  // Next.js Image with unoptimized=true still requires a valid-looking URL or relative path
  try {
    if (url.startsWith('/') || url.startsWith('http')) {
      if (url.startsWith('http')) {
        new URL(url); // This will throw if invalid
      }
      return true;
    }
    return false;
  } catch {
    return false;
  }
};

export default function MenuItemFormModal({
  isOpen,
  mode,
  initialItem,
  categories,
  onClose,
  onSubmit,
  push,
}: MenuItemFormModalProps) {
  const [formData, setFormData] = useState<MenuFormState>({
    name: '',
    price: '',
    category: '' as Category | '',
    category_id: '',
    image_url: '',
    is_available: true,
    is_veg: true,
  });
  const [uploadLoading, setUploadLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      if (mode === 'edit' && initialItem) {
        setFormData({
          name: initialItem.name,
          price: initialItem.price.toString(),
          category: initialItem.category,
          category_id: initialItem.category_id || '',
          image_url: initialItem.image_url || '',
          is_available: initialItem.is_available,
          is_veg: initialItem.is_veg ?? true,
        });
      } else if (mode === 'add') {
        setFormData({
          name: '',
          price: '',
          category: '' as Category | '',
          category_id: '',
          image_url: '',
          is_available: true,
          is_veg: true,
        });
      }
    }
  }, [isOpen, mode, initialItem]);

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadLoading(true);
    const fd = new FormData();
    fd.append('file', file);

    try {
      const result = await uploadDishImage(fd);
      if (result.success && result.url) {
        setFormData((prev) => ({ ...prev, image_url: result.url as string }));
      } else {
        push('Upload failed: ' + result.error, 'error');
      }
    } catch (err) {
      const error = err as Error;
      push('Upload error: ' + error.message, 'error');
    } finally {
      setUploadLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const ok = await onSubmit(formData);
      if (!ok) {
        // parent already pushed error toast; keep modal open
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-0 md:p-4">
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-slate-900/60 backdrop-blur-sm"
          />
          <motion.div
            initial={{ scale: 0.9, opacity: 0, y: 20 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.9, opacity: 0, y: 20 }}
            className="bg-white w-full h-full md:h-auto md:max-w-lg md:rounded-[2.5rem] shadow-2xl relative z-10 overflow-auto md:overflow-hidden"
          >
            <div className="p-8">
              <div className="flex items-center justify-between mb-8">
                <div>
                  <h2 className="font-heading text-2xl font-bold text-slate-900">
                    {mode === 'add' ? 'Add New Dish' : 'Edit Dish'}
                  </h2>
                  <p className="text-slate-500 text-sm">Fill in the details below</p>
                </div>
                <button
                  onClick={onClose}
                  className="p-2 bg-slate-50 text-slate-400 hover:text-slate-600 rounded-full transition-colors"
                >
                  <X size={24} />
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-6">
                <div>
                  <label htmlFor="dishName" className="block text-xs font-bold text-slate-400 uppercase tracking-widest mb-2 px-1">Dish Name</label>
                  <input
                    id="dishName"
                    type="text"
                    placeholder="e.g. Garlic Naan"
                    className="w-full bg-slate-50 border-0 rounded-2xl p-4 text-slate-900 placeholder:text-slate-300 focus:ring-2 focus:ring-orange-500 transition-all outline-none"
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    required
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 md:gap-6">
                  <div>
                    <label htmlFor="dishPrice" className="block text-xs font-bold text-slate-400 uppercase tracking-widest mb-2 px-1">Price (Rs)</label>
                    <input
                      id="dishPrice"
                      type="number"
                      placeholder="0.00"
                      className="w-full bg-slate-50 border-0 rounded-2xl p-4 text-slate-900 placeholder:text-slate-300 focus:ring-2 focus:ring-orange-500 transition-all outline-none"
                      value={formData.price}
                      onChange={(e) => setFormData({ ...formData, price: e.target.value })}
                      required
                      step="0.01"
                    />
                  </div>
                  <div>
                    <label htmlFor="dishCategory" className="block text-xs font-bold text-slate-400 uppercase tracking-widest mb-2 px-1">Category</label>
                    <select
                      id="dishCategory"
                      className="w-full bg-slate-50 border-0 rounded-2xl p-4 text-slate-900 focus:ring-2 focus:ring-orange-500 transition-all outline-none appearance-none cursor-pointer"
                      value={formData.category_id}
                      onChange={(e) => {
                        const catId = e.target.value;
                        const selectedCat = categories.find(c => c.id === catId);
                        setFormData({
                          ...formData,
                          category_id: catId,
                          category: (selectedCat?.name || '') as Category,
                        });
                      }}
                      required
                    >
                      <option value="" disabled>Select category</option>
                      {categories.map(cat => (
                        <option key={cat.id} value={cat.id}>{cat.name}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="imageUrl" className="block text-xs font-bold text-slate-400 uppercase tracking-widest mb-2 px-1">
                    {formData.image_url ? 'Validated Image URL' : 'Image (Upload or URL)'}
                  </label>

                  {/* Visual Preview */}
                  {formData.image_url && isValidPreviewUrl(formData.image_url) && (
                    <div className="mb-4 relative w-full aspect-video rounded-2xl overflow-hidden bg-slate-50 border-2 border-slate-100 group">
                      <Image
                        src={formData.image_url}
                        alt="Preview"
                        fill
                        className="object-cover"
                        unoptimized={!canOptimizeImageSrc(formData.image_url)}
                      />
                      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                        <p className="text-white text-xs font-bold uppercase tracking-widest">Live Preview</p>
                      </div>
                    </div>
                  )}

                  {!formData.image_url && (
                    <div className="mb-4 w-full aspect-video rounded-2xl border-2 border-dashed border-slate-200 bg-slate-50 flex flex-col items-center justify-center text-slate-400 gap-2">
                      <ImageIcon size={40} strokeWidth={1} />
                      <p className="text-[10px] font-black uppercase tracking-widest">No Image Provided</p>
                    </div>
                  )}

                  <div className="flex gap-3">
                    <div className="relative flex-1 group/input">
                      <div className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-300 group-focus-within/input:text-orange-500 transition-colors">
                        <ImageIcon size={20} />
                      </div>
                      <input
                        id="imageUrl"
                        type="url"
                        placeholder="Paste URL or use upload..."
                        className="w-full bg-slate-50 border-0 rounded-2xl py-4 pl-12 pr-4 text-slate-900 placeholder:text-slate-300 focus:ring-2 focus:ring-orange-500 transition-all outline-none text-sm"
                        value={formData.image_url}
                        onChange={(e) => setFormData({ ...formData, image_url: e.target.value })}
                        required
                      />
                      {isGalleryUrl(formData.image_url) && (
                        <motion.p
                          initial={{ opacity: 0, y: -5 }}
                          animate={{ opacity: 1, y: 0 }}
                          className="text-[10px] font-bold text-orange-500 uppercase tracking-widest mt-2 px-1"
                        >
                          ⚠️ Warning: This looks like a gallery page, not a direct image. Next.js may not render it.
                        </motion.p>
                      )}
                    </div>

                    <input
                      type="file"
                      ref={fileInputRef}
                      className="hidden"
                      accept="image/*"
                      onChange={handleFileChange}
                    />

                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploadLoading}
                      className="flex items-center justify-center aspect-square h-[56px] bg-slate-100 text-slate-600 rounded-2xl hover:bg-slate-200 transition-all active:scale-95 disabled:opacity-50"
                      title="Upload from computer"
                    >
                      {uploadLoading ? <Loader2 className="animate-spin" size={20} /> : <Plus size={24} />}
                    </button>
                  </div>
                </div>

                <fieldset className="border-0 p-0">
                  <legend className="block text-xs font-bold text-slate-400 uppercase tracking-widest mb-2 px-1">
                    Food Type
                  </legend>
                  <div className="flex gap-3">
                    <button
                      type="button"
                      onClick={() => setFormData({ ...formData, is_veg: true })}
                      aria-pressed={formData.is_veg}
                      className={`flex-1 rounded-2xl py-3 text-sm font-bold border ${formData.is_veg ? 'bg-green-50 border-green-500 text-green-700' : 'bg-slate-50 border-slate-200 text-slate-400'}`}
                    >
                      Veg
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormData({ ...formData, is_veg: false })}
                      aria-pressed={!formData.is_veg}
                      aria-label="Non-veg"
                      className={`flex-1 rounded-2xl py-3 text-sm font-bold border ${!formData.is_veg ? 'bg-amber-50 border-amber-600 text-amber-800' : 'bg-slate-50 border-slate-200 text-slate-400'}`}
                    >
                      Non-Veg
                    </button>
                  </div>
                </fieldset>

                <div className="pt-4 flex gap-3">
                  <button
                    type="button"
                    onClick={onClose}
                    className="flex-1 py-4 px-6 bg-slate-50 text-slate-500 rounded-2xl font-black uppercase tracking-widest hover:bg-slate-100 transition-all border border-slate-100"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="flex-[2] py-4 px-6 bg-primary text-white rounded-2xl font-black uppercase tracking-widest hover:scale-[1.02] active:scale-[0.98] transition-all shadow-xl shadow-primary/30 flex items-center justify-center gap-2"
                  >
                    {submitting ? (
                      <Loader2 className="animate-spin" size={20} />
                    ) : (
                      mode === 'add' ? 'Create Dish' : 'Save Changes'
                    )}
                  </button>
                </div>
              </form>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
