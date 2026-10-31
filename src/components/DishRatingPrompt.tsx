'use client';

import { useEffect, useState } from 'react';
import { Star } from 'lucide-react';
import { submitDishRatings, getOrderRatings } from '@/app/actions/ratingActions';

interface DishRatingPromptProps {
  orderId: string;
  items: { id: string; name: string }[];
}

export default function DishRatingPrompt({ orderId, items }: DishRatingPromptProps) {
  const [ratings, setRatings] = useState<Record<string, number>>({});
  const [comments, setComments] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getOrderRatings(orderId).then((res) => {
      if (cancelled || !res.success || !res.data) return;
      const r: Record<string, number> = {};
      const c: Record<string, string> = {};
      for (const row of res.data) {
        r[row.menuItemId] = row.rating;
        if (row.comment) c[row.menuItemId] = row.comment;
      }
      setRatings(r);
      setComments(c);
      if (res.data.length > 0) setDone(true);
    });
    return () => { cancelled = true; };
  }, [orderId]);

  if (items.length === 0) return null;

  const handleSubmit = async () => {
    const payload = items
      .filter((i) => ratings[i.id] >= 1)
      .map((i) => ({ menuItemId: i.id, rating: ratings[i.id], comment: comments[i.id]?.trim() || undefined }));
    if (payload.length === 0) {
      setError('Tap stars for at least one dish.');
      return;
    }
    setSubmitting(true);
    setError(null);
    const res = await submitDishRatings(orderId, payload);
    setSubmitting(false);
    if (res.success) setDone(true);
    else setError(res.error ?? 'Could not save your rating.');
  };

  return (
    <div className="mt-6 bg-white p-5 sm:p-8 rounded-bento shadow-xl shadow-gray-200 border border-gray-100" data-testid="dish-rating-prompt">
      <h3 className="font-heading text-xl font-bold text-gray-900 mb-1">Rate your dishes</h3>
      <p className="text-sm text-gray-400 mb-6">How was the food? Your feedback helps others.</p>

      {done ? (
        <p className="text-emerald-600 font-bold">Thanks for rating!</p>
      ) : (
        <>
          <div className="space-y-6">
            {items.map((item) => (
              <div key={item.id}>
                <p className="font-bold text-gray-900 mb-2">{item.name}</p>
                <div className="flex items-center gap-1 mb-2">
                  {[1, 2, 3, 4, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      aria-label={`Rate ${item.name} ${n} stars`}
                      onClick={() => setRatings((prev) => ({ ...prev, [item.id]: n }))}
                      className="p-1"
                    >
                      <Star size={24} className={ratings[item.id] >= n ? 'fill-amber-400 text-amber-400' : 'text-gray-300'} />
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  maxLength={200}
                  placeholder="Add a short note (optional)"
                  value={comments[item.id] ?? ''}
                  onChange={(e) => setComments((prev) => ({ ...prev, [item.id]: e.target.value }))}
                  aria-label={`Comment for ${item.name}`}
                  className="w-full rounded-xl border border-gray-200 px-3 py-2 text-sm"
                />
              </div>
            ))}
          </div>

          {error && <p className="mt-4 text-sm text-red-500 font-bold">{error}</p>}

          <button
            type="button"
            onClick={handleSubmit}
            disabled={submitting}
            aria-label="Submit rating"
            className="mt-6 rounded-store-pill bg-primary px-6 py-3 text-sm font-bold text-white disabled:opacity-50"
          >
            {submitting ? 'Saving…' : 'Submit rating'}
          </button>
        </>
      )}
    </div>
  );
}
