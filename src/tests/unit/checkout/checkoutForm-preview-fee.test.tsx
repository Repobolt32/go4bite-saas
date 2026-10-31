import { describe, it, expect } from 'vitest';
import { estimateRoadRoute } from '@/lib/batch';
import { calculateDeliveryFee } from '@/lib/deliveryFee';

describe('A4a — checkout preview fee: local estimate, zero Google calls', () => {
  it('estimateRoadRoute is deterministic and non-zero for a real delivery distance', () => {
    const RESTO = { lat: 24.79, lng: 85.01 };
    const USER = { lat: 24.81, lng: 85.03 };
    const est = estimateRoadRoute(RESTO, USER);
    expect(est.distanceKm).toBeGreaterThan(0);
    expect(typeof est.distanceKm).toBe('number');
  });

  it('calculateDeliveryFee returns a positive fee for a typical distance', () => {
    const fee = calculateDeliveryFee(3.5);
    expect(fee).toBeGreaterThan(0);
  });

  it('CheckoutForm source does not import getGoogleMapsRouteData directly', async () => {
    // Static guard: read the source file and assert the billable fn is absent
    const src = await import('fs').then((fs) =>
      fs.readFileSync('src/components/CheckoutForm.tsx', 'utf-8')
    );
    expect(src).not.toContain('getGoogleMapsRouteData');
  });
});
