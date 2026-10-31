'use client';

import type { MenuDraftItem } from '@/types/onboarding';

type Props = {
  items: MenuDraftItem[];
  onChange: (next: MenuDraftItem[]) => void;
  onUse?: () => void;
};

export default function MenuReviewTable({ items, onChange, onUse }: Props) {
  const allValid = items.length > 0 && items.every((r) => r.name.trim() && r.price > 0);

  return (
    <div className="space-y-3">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs uppercase text-gray-500">
              <th className="text-left p-2">Name</th>
              <th className="text-left p-2">Price</th>
              <th className="text-left p-2">Category</th>
              <th className="text-left p-2">Veg</th>
              <th className="text-left p-2"></th>
            </tr>
          </thead>
          <tbody>
            {items.map((row, idx) => (
              <tr key={idx} className="border-t border-white/10">
                <td className="p-2">
                  <input
                    aria-label="Name"
                    value={row.name}
                    onChange={(e) => {
                      const next = [...items];
                      next[idx] = { ...next[idx], name: e.target.value };
                      onChange(next);
                    }}
                    className="w-full p-1 bg-white/5 border border-white/10 rounded text-white"
                    placeholder="Dish name"
                  />
                </td>
                <td className="p-2">
                  <input
                    aria-label="Price"
                    type="number"
                    value={row.price || ''}
                    onChange={(e) => {
                      const price = Number(e.target.value);
                      const next = [...items];
                      next[idx] = { ...next[idx], price: price || 0 };
                      onChange(next);
                    }}
                    className="w-full p-1 bg-white/5 border border-white/10 rounded text-white"
                  />
                </td>
                <td className="p-2">
                  <input
                    aria-label="Category"
                    list="menu-categories"
                    value={row.category}
                    onChange={(e) => {
                      const next = [...items];
                      next[idx] = { ...next[idx], category: e.target.value };
                      onChange(next);
                    }}
                    className="w-full p-1 bg-white/5 border border-white/10 rounded text-white"
                  />
                </td>
                <td className="p-2">
                  <input
                    aria-label="isVeg"
                    type="checkbox"
                    checked={row.isVeg}
                    onChange={(e) => {
                      const next = [...items];
                      next[idx] = { ...next[idx], isVeg: e.target.checked };
                      onChange(next);
                    }}
                  />
                </td>
                <td className="p-2">
                  <button
                    type="button"
                    aria-label="Remove"
                    onClick={() => {
                      const next = items.filter((_, i) => i !== idx);
                      onChange(next);
                    }}
                    className="text-red-400 text-xs"
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <datalist id="menu-categories">
          <option value="Starters" />
          <option value="Main Course" />
          <option value="Beverages" />
          <option value="Desserts" />
          <option value="Other" />
        </datalist>
      </div>
      <div className="flex gap-3">
        <button
          type="button"
          onClick={() => onChange([...items, { name: '', price: 0, category: 'Other', isVeg: true }])}
          className="px-3 py-1 text-xs border border-white/20 rounded-lg text-white"
        >
          Add dish
        </button>
        {onUse && (
          <button
            type="button"
            onClick={onUse}
            disabled={!allValid}
            className="px-4 py-1 text-xs bg-primary text-white rounded-lg disabled:opacity-40"
          >
            Use this menu ({items.length} dishes)
          </button>
        )}
      </div>
    </div>
  );
}
