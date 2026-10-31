-- license columns on restaurants (central license read: restaurant_id, active, plan_expiry)
ALTER TABLE public.restaurants ADD COLUMN IF NOT EXISTS restaurant_id TEXT;
ALTER TABLE public.restaurants ADD COLUMN IF NOT EXISTS active BOOLEAN DEFAULT true;
ALTER TABLE public.restaurants ADD COLUMN IF NOT EXISTS plan_expiry DATE;

CREATE UNIQUE INDEX IF NOT EXISTS idx_restaurants_restaurant_id ON public.restaurants(restaurant_id) WHERE restaurant_id IS NOT NULL;

ALTER TABLE public.restaurants ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "License anon can read restaurants" ON public.restaurants;
CREATE POLICY "License anon can read restaurants"
  ON public.restaurants FOR SELECT USING (true);
