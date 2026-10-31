-- Generic template seed data for new restaurant clones.
-- Zero restaurant-specific branding (Template Rule).

-- Categories
INSERT INTO public.categories (id, name, display_order, is_active)
VALUES
  ('c0000000-0000-4000-8000-000000000001', 'Starters', 1, true),
  ('c0000000-0000-4000-8000-000000000002', 'Main Course', 2, true),
  ('c0000000-0000-4000-8000-000000000003', 'Beverages', 3, true),
  ('c0000000-0000-4000-8000-000000000004', 'Desserts', 4, true)
ON CONFLICT (id) DO NOTHING;

-- Menu Items
INSERT INTO public.menu_items (id, category_id, name, description, price, is_available, is_veg)
VALUES
  ('d0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001', 'Crispy Corn', 'Sweet corn tossed with herbs and mild spices', 160, true, true),
  ('d0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000001', 'Paneer Tikka', 'Char-grilled cottage cheese cubes with peppers', 220, true, true),
  ('d0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000002', 'Dal Makhani', 'Slow-cooked black lentils with butter and cream', 240, true, true),
  ('d0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000002', 'Veg Biryani', 'Aromatic basmati rice cooked with garden vegetables', 260, true, true),
  ('d0000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000003', 'Fresh Lime Soda', 'Refreshing lime drink sweet and salted', 80, true, true),
  ('d0000000-0000-4000-8000-000000000006', 'c0000000-0000-4000-8000-000000000004', 'Gulab Jamun', 'Warm milk dumplings soaked in cardamom syrup', 100, true, true)
ON CONFLICT (id) DO NOTHING;
