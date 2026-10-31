import { z } from 'zod';

// Postgres returns NULL (not undefined) for nullable columns such as
// menu_items.image_url / category_id, so optional fields must be nullish or
// the whole menu fails validation on any item saved without an image.
//
// tags uses .catch([]): a malformed tags value (JSONB scalar written by a
// buggy/compromised admin call) must degrade that ONE field, never blank the
// whole customer menu.
const MenuItemSchema = z.object({
  id: z.string(),
  name: z.string(),
  price: z.number().finite().nonnegative(),
  category: z.string(),
  category_id: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  image_url: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  description: z
    .string()
    .nullish()
    .transform((v) => v ?? undefined),
  tags: z.array(z.string()).catch([]),
  is_available: z.boolean(),
  is_veg: z
    .boolean()
    .nullish()
    .transform((v) => v ?? undefined),
});

const CategorySchema = z.object({
  id: z.string(),
  name: z.string(),
  display_order: z.number().finite().int(),
  is_active: z.boolean(),
});

export type ValidatedMenuItem = z.infer<typeof MenuItemSchema>;
export type ValidatedCategory = z.infer<typeof CategorySchema>;

export function validateMenuItems(data: unknown[]): { success: true; data: ValidatedMenuItem[] } | { success: false; error: string } {
  const result = z.array(MenuItemSchema).safeParse(data);
  if (result.success) {
    return { success: true, data: result.data };
  }
  // One malformed row must not blank the whole menu: keep the parseable
  // items and drop only the offending ones. Fail outright only when nothing
  // survives (e.g. the query returned a completely different shape).
  const salvaged: ValidatedMenuItem[] = [];
  for (const entry of data) {
    const item = MenuItemSchema.safeParse(entry);
    if (item.success) salvaged.push(item.data);
  }
  if (salvaged.length > 0) {
    return { success: true, data: salvaged };
  }
  return { success: false, error: result.error.message };
}

export function validateCategories(data: unknown[]): { success: true; data: ValidatedCategory[] } | { success: false; error: string } {
  const result = z.array(CategorySchema).safeParse(data);
  if (result.success) {
    return { success: true, data: result.data };
  }
  const salvaged: ValidatedCategory[] = [];
  for (const entry of data) {
    const category = CategorySchema.safeParse(entry);
    if (category.success) salvaged.push(category.data);
  }
  if (salvaged.length > 0) {
    return { success: true, data: salvaged };
  }
  return { success: false, error: result.error.message };
}
