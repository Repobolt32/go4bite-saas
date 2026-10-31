import React from 'react';
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import AddressPicker from '@/components/AddressPicker';
import type { SavedAddress } from '@/lib/addressBook';

const addr: SavedAddress = {
  id: 'a1',
  label: 'Home',
  address: 'Flat 402, Sector 15',
  lat: 28.7041,
  lng: 77.1025,
  distanceKm: 4.6,
  savedAt: 1,
};

it('renders radios and fires onSelect', () => {
  const onSelect = vi.fn();
  render(
    <AddressPicker
      addresses={[addr]}
      selectedId={null}
      onSelect={onSelect}
      onRemove={vi.fn()}
      canSave={false}
      saving={false}
      saveError={null}
      label=""
      onLabelChange={vi.fn()}
      onSave={vi.fn()}
    />
  );
  fireEvent.click(screen.getByTestId('address-radio-a1'));
  expect(onSelect).toHaveBeenCalledWith(addr);
});

it('renders cards with fee preview and triggers onSelect when clicking the card body', () => {
  const onSelect = vi.fn();
  render(
    <AddressPicker
      addresses={[addr]}
      selectedId="a1"
      onSelect={onSelect}
      onRemove={vi.fn()}
      canSave={false}
      saving={false}
      saveError={null}
      label=""
      onLabelChange={vi.fn()}
      onSave={vi.fn()}
      deliveryFeeCalculator={(km) => Math.round(km * 10)}
    />
  );
  expect(screen.getByText('₹46 base fee')).toBeInTheDocument();
  expect(screen.getByText('Selected')).toBeInTheDocument();
  fireEvent.click(screen.getByText('Flat 402, Sector 15'));
  expect(onSelect).toHaveBeenCalledWith(addr);
});

it('fires onRemove when remove button is clicked', () => {
  const onRemove = vi.fn();
  render(
    <AddressPicker
      addresses={[addr]}
      selectedId={null}
      onSelect={vi.fn()}
      onRemove={onRemove}
      canSave={false}
      saving={false}
      saveError={null}
      label=""
      onLabelChange={vi.fn()}
      onSave={vi.fn()}
    />
  );
  fireEvent.click(screen.getByTestId('address-remove-a1'));
  expect(onRemove).toHaveBeenCalledWith('a1');
});

it('shows save row only when canSave, supports 1-tap quick chips, and fires onSave', () => {
  const onSave = vi.fn();
  const onLabelChange = vi.fn();
  render(
    <AddressPicker
      addresses={[]}
      selectedId={null}
      onSelect={vi.fn()}
      onRemove={vi.fn()}
      canSave
      saving={false}
      saveError={null}
      label="Work"
      onLabelChange={onLabelChange}
      onSave={onSave}
    />
  );
  // 1-tap chip for Home
  fireEvent.click(screen.getByRole('button', { name: /home/i }));
  expect(onLabelChange).toHaveBeenCalledWith('Home');

  // Input change
  fireEvent.change(screen.getByLabelText(/Save this pin as/i), { target: { value: 'Work' } });
  fireEvent.click(screen.getByTestId('save-address-row'));
  expect(onSave).toHaveBeenCalled();
});

it('surfaces saveError', () => {
  render(
    <AddressPicker
      addresses={[]}
      selectedId={null}
      onSelect={vi.fn()}
      onRemove={vi.fn()}
      canSave
      saving={false}
      saveError="Could not reach pricing"
      label=""
      onLabelChange={vi.fn()}
      onSave={vi.fn()}
    />
  );
  expect(screen.getByText(/Could not reach pricing/i)).toBeInTheDocument();
});

it('respects view="cards-only" and view="save-only" modes', () => {
  const { rerender } = render(
    <AddressPicker
      view="cards-only"
      addresses={[addr]}
      selectedId={null}
      onSelect={vi.fn()}
      onRemove={vi.fn()}
      canSave={true}
      saving={false}
      saveError={null}
      label="Home"
      onLabelChange={vi.fn()}
      onSave={vi.fn()}
    />
  );
  expect(screen.getByTestId('address-radio-a1')).toBeInTheDocument();
  expect(screen.queryByTestId('save-address-row')).toBeNull();

  rerender(
    <AddressPicker
      view="save-only"
      addresses={[addr]}
      selectedId={null}
      onSelect={vi.fn()}
      onRemove={vi.fn()}
      canSave={true}
      saving={false}
      saveError={null}
      label="Home"
      onLabelChange={vi.fn()}
      onSave={vi.fn()}
    />
  );
  expect(screen.queryByTestId('address-radio-a1')).toBeNull();
  expect(screen.getByTestId('save-address-row')).toBeInTheDocument();
});

it('supports keyboard navigation via Enter key on radio and properly associates label with radio', () => {
  const onSelect = vi.fn();
  render(
    <AddressPicker
      addresses={[addr]}
      selectedId={null}
      onSelect={onSelect}
      onRemove={vi.fn()}
      canSave={false}
      saving={false}
      saveError={null}
      label=""
      onLabelChange={vi.fn()}
      onSave={vi.fn()}
    />
  );
  const radio = screen.getByTestId('address-radio-a1');
  const label = screen.getByText('Home');
  expect(label.getAttribute('for')).toBe('address-radio-a1');
  expect(radio.getAttribute('aria-describedby')).toBe('address-desc-a1');

  // Trigger Enter on the radio
  fireEvent.keyDown(radio, { key: 'Enter' });
  expect(onSelect).toHaveBeenCalledWith(addr);
});
