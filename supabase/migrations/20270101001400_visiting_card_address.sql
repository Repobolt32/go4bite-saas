-- Migration: 20270101001400_visiting_card_address.sql
-- #218: optional address printed on the owner's visiting card preview/export.
-- Additive and restaurant-neutral: nullable TEXT column, no seeds or drops.
ALTER TABLE public.restaurant_profile
  ADD COLUMN IF NOT EXISTS visiting_card_address TEXT;
