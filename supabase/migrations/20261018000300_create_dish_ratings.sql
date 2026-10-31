-- Per-dish ratings, verified purchases only (Spec Part A).
-- Restaurant-neutral: no seeds, no brand data. Service-role-only.
CREATE TABLE IF NOT EXISTS public.dish_ratings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  menu_item_id UUID REFERENCES public.menu_items(id) ON DELETE SET NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One rating per ordered dish line per order (idempotent resubmit target).
CREATE UNIQUE INDEX IF NOT EXISTS idx_dish_ratings_order_item
  ON public.dish_ratings(order_id, menu_item_id);

CREATE INDEX IF NOT EXISTS idx_dish_ratings_menu_item
  ON public.dish_ratings(menu_item_id);

ALTER TABLE public.dish_ratings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role manages dish_ratings" ON public.dish_ratings;
CREATE POLICY "Service role manages dish_ratings" ON public.dish_ratings
  FOR ALL TO service_role USING (true) WITH CHECK (true);
