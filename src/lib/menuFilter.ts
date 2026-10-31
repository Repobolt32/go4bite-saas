export function filterVegItems<T extends { is_veg?: boolean }>(items: T[], vegOnly: boolean): T[] {
  return vegOnly ? items.filter((item) => item.is_veg !== false) : items;
}
