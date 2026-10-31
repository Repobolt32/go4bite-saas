import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import MenuReviewTable from '@/components/setup/MenuReviewTable';

const seed = [
  { name: 'Idli', price: 90, category: 'Starters', isVeg: true },
  { name: 'Masala Dosa', price: 140, category: 'Starters', isVeg: true },
];

describe('MenuReviewTable', () => {
  it('edits a price and reports the change', () => {
    const onChange = vi.fn();
    render(<MenuReviewTable items={seed} onChange={onChange} />);
    const price = screen.getAllByLabelText(/price/i)[0];
    fireEvent.change(price, { target: { value: '95' } });
    expect(onChange).toHaveBeenCalledWith([{ ...seed[0], price: 95 }, seed[1]]);
  });

  it('removes a row', () => {
    const onChange = vi.fn();
    render(<MenuReviewTable items={seed} onChange={onChange} />);
    fireEvent.click(screen.getAllByRole('button', { name: /remove/i })[1]);
    expect(onChange).toHaveBeenCalledWith([seed[0]]);
  });

  it('adds an empty row', () => {
    const onChange = vi.fn();
    render(<MenuReviewTable items={seed} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /add dish/i }));
    expect(onChange).toHaveBeenCalledWith([...seed, { name: '', price: 0, category: 'Other', isVeg: true }]);
  });

  it('blocks "use this menu" while rows are incomplete', () => {
    const onUse = vi.fn();
    render(<MenuReviewTable items={[{ name: '', price: 0, category: 'Other', isVeg: true }]} onChange={vi.fn()} onUse={onUse} />);
    const btn = screen.getByRole('button', { name: /use this menu/i }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });
});
