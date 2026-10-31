'use client';

import { useEffect, useState } from 'react';
import { X, Save, Tag } from 'lucide-react';

type PriceEditCellProps = {
  editing: boolean;
  loading: boolean;
  initialPrice: string;
  onStartEdit: () => void;
  onSave: (price: string) => void;
  onCancel: () => void;
};

export default function PriceEditCell({
  editing,
  loading,
  initialPrice,
  onStartEdit,
  onSave,
  onCancel,
}: PriceEditCellProps) {
  const [editPrice, setEditPrice] = useState(initialPrice);

  useEffect(() => {
    if (editing) {
      setEditPrice(initialPrice);
    }
  }, [editing, initialPrice]);

  if (editing) {
    return (
      <div className="flex items-center gap-2 flex-1 animate-in slide-in-from-left-2 transition-all">
        <div className="relative flex-1">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 font-bold text-xs">Rs </span>
          <input
            autoFocus
            type="number"
            value={editPrice}
            onChange={(e) => setEditPrice(e.target.value)}
            className="w-full pl-6 pr-3 py-2 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold focus:ring-2 focus:ring-primary/20 focus:border-primary outline-none transition-all"
          />
        </div>
        <button
          onClick={() => onSave(editPrice)}
          className="p-2 bg-primary text-white rounded-xl shadow-lg shadow-primary/20 hover:scale-105 transition-transform"
          disabled={loading}
        >
          <Save size={18} />
        </button>
        <button
          onClick={onCancel}
          className="p-2 bg-slate-100 text-slate-400 rounded-xl hover:bg-slate-200 transition-colors"
        >
          <X size={18} />
        </button>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-between flex-1">
      <span className="text-xl font-black text-slate-900 tracking-tight">Rs {initialPrice}</span>
      <button
        onClick={onStartEdit}
        className="flex items-center gap-2 text-xs font-black uppercase tracking-widest text-primary hover:bg-primary/5 px-3 py-2 rounded-xl transition-all border border-transparent hover:border-primary/10"
      >
        <Tag size={14} /> Update Price
      </button>
    </div>
  );
}
