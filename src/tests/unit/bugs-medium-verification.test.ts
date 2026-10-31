/**
 * Medium Bug Verification Tests
 * 
 * Tests that validate the status of medium-severity bugs from issues-open.md
 * BUG-17, QOL-03, QOL-05, QOL-06, BUG-18
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

// ──────────────────────────────────────────
// BUG-17: Offers Table Migration Not Applied
// ──────────────────────────────────────────
describe('BUG-17: Offers Table Migration', () => {
  it('migration file exists in supabase/migrations', () => {
    const migrationDir = path.resolve(process.cwd(), 'supabase/migrations');
    const files = fs.readdirSync(migrationDir);
    const offersMigration = files.find(f => f.includes('offers'));
    expect(offersMigration).toBeDefined();
    expect(offersMigration).toMatch(/create_offers/);
  });
});

// ──────────────────────────────────────────
// QOL-03: Blind Type Cast `as unknown as MenuItem[]`
// ──────────────────────────────────────────
describe('QOL-03: Blind Type Cast', () => {
  it('useMenu.ts does not contain "as unknown as MenuItem"', () => {
    const sourcePath = path.resolve(process.cwd(), 'src/hooks/useMenu.ts');
    const content = fs.readFileSync(sourcePath, 'utf-8');
    expect(content).not.toMatch(/as unknown as MenuItem/);
  });

  it('menuValidation.ts uses Zod validation', () => {
    const validationPath = path.resolve(process.cwd(), 'src/lib/menuValidation.ts');
    const content = fs.readFileSync(validationPath, 'utf-8');
    expect(content).toContain('import { z } from');
    expect(content).toContain('safeParse');
  });

  it('useMenu.ts calls validateMenuItems', () => {
    const sourcePath = path.resolve(process.cwd(), 'src/hooks/useMenu.ts');
    const content = fs.readFileSync(sourcePath, 'utf-8');
    expect(content).toContain('validateMenuItems');
  });
});

// ──────────────────────────────────────────
// QOL-05: Categories Fetched on Every Category Change
// ──────────────────────────────────────────
describe('QOL-05: Categories Fetched on Every Category Change', () => {
  it('useMenu.ts fetches categories in a separate mount-only effect', () => {
    const sourcePath = path.resolve(process.cwd(), 'src/hooks/useMenu.ts');
    const content = fs.readFileSync(sourcePath, 'utf-8');
    
    // Categories should be fetched in a useEffect with empty deps (mount only)
    // The fetchCategories function is defined INSIDE the useEffect
    expect(content).toMatch(/const fetchCategories = async/);
    // There must be a useEffect with empty dependency array
    expect(content).toMatch(/useEffect[\s\S]*?\[\s*\]\s*\)/);
    // Categories should be fetched ONLY once (not on every category change)
    const categoryEffectIndex = content.indexOf('fetchCategories');
    const emptyDepsAfterCategory = content.indexOf('[]', categoryEffectIndex);
    expect(emptyDepsAfterCategory).toBeGreaterThan(-1);
  });

  it('useMenu.ts has separate effects for categories and items', () => {
    const sourcePath = path.resolve(process.cwd(), 'src/hooks/useMenu.ts');
    const content = fs.readFileSync(sourcePath, 'utf-8');
    
    // Check there are TWO useEffects
    const effectCount = (content.match(/useEffect/g) || []).length;
    expect(effectCount).toBeGreaterThanOrEqual(2);
    
    // One should have empty deps (categories), one with [category, categoryMap, ...] (items)
    expect(content).toMatch(/\[category, categoryMap(, categoriesLoaded)?\]/);
  });
});

// ──────────────────────────────────────────
// QOL-06: Hardcoded Rating "4.1"
// ──────────────────────────────────────────
describe('QOL-06: Hardcoded Rating "4.1"', () => {
  it('MenuItemCard.tsx does not contain hardcoded "4.1"', () => {
    const cardPath = path.resolve(process.cwd(), 'src/components/MenuItemCard.tsx');
    const content = fs.readFileSync(cardPath, 'utf-8');
    expect(content).not.toContain('4.1');
  });

  it('MenuItemCard.tsx does not hardcode static star ratings', () => {
    const cardPath = path.resolve(process.cwd(), 'src/components/MenuItemCard.tsx');
    const content = fs.readFileSync(cardPath, 'utf-8');
    // Does not hardcode fake static star rating number
    expect(content).not.toMatch(/>\s*4\.\d\s*</);
  });
});

// ──────────────────────────────────────────
// BUG-18: Menu Images Use External Unsplash URLs
// ──────────────────────────────────────────
describe('BUG-18: Menu Images Use External Unsplash URLs', () => {
  it('MenuItemCard.tsx uses onError fallback for broken images', () => {
    const cardPath = path.resolve(process.cwd(), 'src/components/MenuItemCard.tsx');
    const content = fs.readFileSync(cardPath, 'utf-8');
    
    // Should use onError fallback instead of blocking external URLs
    expect(content).toContain('onError');
    expect(content).toContain('food-placeholder.svg');
  });

  it('food-placeholder.svg exists in public/images', () => {
    const placeholderPath = path.resolve(process.cwd(), 'public/images/food-placeholder.svg');
    expect(fs.existsSync(placeholderPath)).toBe(true);
  });

});
