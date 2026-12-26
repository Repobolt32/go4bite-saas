import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = (p: string) => readFileSync(resolve(__dirname, p), 'utf8');

function extractBody(source: string, fnName: string): string {
  const marker = `export async function ${fnName}(`;
  const start = source.indexOf(marker);
  if (start === -1) return '';
  const next = source.indexOf('\nexport async function ', start + marker.length);
  return next === -1 ? source.slice(start) : source.slice(start, next);
}

describe('no per-pair Google loops (BUG-061)', () => {
  const ownerActions = read('../../../../src/app/actions/ownerActions.ts');
  const ownerAdvisories = read('../../../../src/lib/ownerAdvisoriesRead.ts');
  const riderActions = read('../../../../src/app/actions/riderActions.server.ts');

  const ownerRecBody = extractBody(ownerAdvisories, 'readBatchRecommendations');
  const ownerAlertsBody = extractBody(ownerAdvisories, 'readLostBatchAlerts');
  const riderOffersBody = extractBody(riderActions, 'getOffersForRider');

  it('owner advisory sweeps contain no pairwise Google call', () => {
    expect(ownerRecBody).not.toMatch(/getGoogleMapsRouteData\s*\(/);
    expect(ownerAlertsBody).not.toMatch(/getGoogleMapsRouteData\s*\(/);
  });

  it('rider advisory sweep contains no pairwise Google call (expected fail until B5)', () => {
    expect(riderOffersBody).not.toMatch(/getGoogleMapsRouteData\s*\(/);
  });

  it('owner advisory sweeps route through resolveBatchGate', () => {
    expect(ownerRecBody).toMatch(/resolveBatchGate\(/);
    expect(ownerAlertsBody).toMatch(/resolveBatchGate\(/);
  });

  it('rider feed is solo-only: batching and pairwise routing live on the owner path', () => {
    // S2-03 removes the rider-side batch advisory sweep. Only the owner may
    // combine a second order, so the rider feed never routes a pair.
    expect(riderOffersBody).not.toMatch(/resolveBatchGate\(/);
    expect(riderOffersBody).not.toMatch(/getGoogleMapsRouteData\s*\(/);
  });

  it('combine/instant-dispatch paths intentionally keep authoritative Google validation (fail-closed money path)', () => {
    // Guard that nobody over-removes the authoritative getGoogleMapsRouteData calls in combineAndDispatch/combineHeldPair.
    expect(ownerActions).toMatch(/getGoogleMapsRouteData\s*\(/);
  });
});
