import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import MapPinPicker from '@/components/setup/MapPinPicker';

type ClickCb = (e: { latLng: { lat: () => number; lng: () => number } }) => void;

vi.mock('@/lib/googleMapsLoader', () => ({ loadGoogleMaps: vi.fn().mockResolvedValue(undefined) }));

describe('MapPinPicker', () => {
  beforeEach(() => { delete (window as unknown as { google?: unknown }).google; });

  it('falls back to manual inputs when no API key', () => {
    render(<MapPinPicker apiKey="" onChange={vi.fn()} />);
    expect(screen.getByLabelText(/latitude/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/longitude/i)).toBeInTheDocument();
  });

  it('reports clicks on the map', async () => {
    let clickCb: ClickCb | undefined;
    class Map { constructor() { /* noop */ } addListener(_: string, cb: ClickCb) { clickCb = cb; } }
    class Marker { constructor() { /* noop */ } setMap() { /* noop */ } setPosition() { /* noop */ } }
    (window as unknown as { google: unknown }).google = {
      maps: {
        Map, Marker,
        event: { addListener: (_o: unknown, _e: string, cb: ClickCb) => { clickCb = cb; } },
        MapId: {},
      },
    };
    const onChange = vi.fn();
    render(<MapPinPicker apiKey="test-key" onChange={onChange} />);
    // wait for effect to run
    await vi.waitFor(() => expect(clickCb).toBeDefined());
    clickCb?.({ latLng: { lat: () => 18.5201, lng: () => 73.8567 } });
    expect(onChange).toHaveBeenCalledWith({ lat: 18.5201, lng: 73.8567 });
  });
});
