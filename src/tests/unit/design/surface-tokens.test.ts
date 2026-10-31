import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const css = readFileSync(resolve('src/app/globals.css'), 'utf8');

describe('surface tokens — glass-card contract', () => {
  it('defines .glass-card (referenced by 15 JSX elements / E2E locators)', () => {
    expect(css).toMatch(/\.glass-card\s*\{/);
  });

  it('declares the 3-tier elevation shadow tokens', () => {
    expect(css).toContain('--shadow-elev-1:');
    expect(css).toContain('--shadow-elev-2:');
    expect(css).toContain('--shadow-elev-3:');
  });

  it('gives .glass-card a resting elev-2 shadow, white surface, card radius', () => {
    const block = css.match(/\.glass-card\s*\{[^}]*\}/)?.[0] ?? '';
    expect(block).toContain('--shadow-elev-2');
    expect(block).toContain('--color-surface');
    expect(block).toContain('--radius-card');
  });

  it('keeps hover lift subtle: elev-3 + translateY(-2px)', () => {
    const hover = css.match(/\.glass-card:hover\s*\{[^}]*\}/)?.[0] ?? '';
    expect(hover).toContain('--shadow-elev-3');
    expect(hover).toContain('translateY(-2px)');
  });

  it('defines the control radius token', () => {
    expect(css).toContain('--radius-ctl:');
  });
});
