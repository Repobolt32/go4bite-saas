export interface SampleMenuItem {
  name: string;
  price: number;
  category: string;
  isVeg: boolean;
  description: string;
}

export const SAMPLE_CATEGORIES = ['Starters', 'Main Course', 'Beverages', 'Desserts'] as const;

export const SAMPLE_MENU_ITEMS: SampleMenuItem[] = [
  { name: 'Crispy Corn', price: 160, category: 'Starters', isVeg: true, description: 'Crunchy golden corn tossed with herbs and spices.' },
  { name: 'Paneer Tikka', price: 220, category: 'Starters', isVeg: true, description: 'Char-grilled cottage cheese marinated in smoky spices.' },
  { name: 'Dal Makhani', price: 240, category: 'Main Course', isVeg: true, description: 'Slow-cooked black lentils finished with butter and cream.' },
  { name: 'Veg Biryani', price: 260, category: 'Main Course', isVeg: true, description: 'Fragrant basmati rice layered with spiced vegetables.' },
  { name: 'Fresh Lime Soda', price: 80, category: 'Beverages', isVeg: true, description: 'Zesty lime with soda, sweet or salty.' },
  { name: 'Gulab Jamun', price: 100, category: 'Desserts', isVeg: true, description: 'Warm milk dumplings in rose-cardamom syrup.' },
];
