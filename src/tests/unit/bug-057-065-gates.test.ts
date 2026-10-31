import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ownerSrc = () => readFileSync(join(process.cwd(), 'src/components/owner/OwnerDashboardClient.tsx'), 'utf8');
const menuSrc = () => readFileSync(join(process.cwd(), 'src/hooks/useMenu.ts'), 'utf8');
const riderSrc = () => readFileSync(join(process.cwd(), 'src/app/rider/dashboard/page.tsx'), 'utf8');
const riderOnlineSyncSrc = () => readFileSync(join(process.cwd(), 'src/components/rider/useRiderOnlineSync.ts'), 'utf8');
const adminSrc = () => readFileSync(join(process.cwd(), 'src/app/admin/layout.tsx'), 'utf8');

describe('BUG-057: Owner dashboard poll must not clobber optimistic updates', () => {
  it('tracks in-flight order ids with a ref and guards poll setOrders', () => {
    const s = ownerSrc();
    expect(s).toMatch(/pendingOrderIdsRef|pendingIdsRef|inFlight.*Ref/);
    expect(s).toMatch(/useRef<Set<string>>/);
    expect(s).toMatch(/\.add\(orderId\)/);
    expect(s).toMatch(/\.delete\(orderId\)/);
    expect(s).toMatch(/pendingOrderIdsRef\.current\.size|pendingIdsRef\.current\.size|inFlight.*\.size/);
    expect(s).toMatch(/if\s*\(.*pendingOrderIdsRef\.current\.size.*\)/);
  });
});

describe('BUG-058: useMenu must not flash empty when categoryMap empty', () => {
  it('guards fetch until categoryMap populated', () => {
    const s = menuSrc();
    expect(s).toMatch(/categoryMap\.size/);
    expect(s).toMatch(/category\s*!==\s*'All'.*categoryMap\.size|categoryMap\.size.*category\s*!==/s);
    expect(s).toMatch(/return;/);
  });
});

describe('BUG-059: Rider online toggle race serialised', () => {
  it('uses sequence/token to ignore stale responses', () => {
    // F13: the seq guard moved into the hook; the page must delegate to it.
    expect(riderSrc()).toMatch(/useRiderOnlineSync/);
    const s = riderOnlineSyncSrc();
    expect(s).toMatch(/onlineRequestSeqRef|requestSeqRef|seqRef|onlineSeqRef/);
    expect(s).toMatch(/\+\+.*\.current|seq\s*=\s*\+\+/);
    expect(s).toMatch(/seq\s*!==.*\.current|seqRef\.current\s*!==/);
  });
});

describe('BUG-060: notifiedOrderIdsRef must be bounded', () => {
  it('prunes stale ids and caps size', () => {
    const s = adminSrc();
    expect(s).toMatch(/notifiedOrderIdsRef\.current\.delete/);
    expect(s).toMatch(/activeIds|confirmedOrders\.map/);
    expect(s).toMatch(/\.size\s*>\s*\d+/);
  });
});

describe('BUG-065: admin delivery toggle pending guard', () => {
  it('guards rapid clicks with pending flag', () => {
    const s = adminSrc();
    expect(s).toMatch(/deliveryToggling|deliveryPending|isTogglingDelivery|togglePending/);
    expect(s).toMatch(/if\s*\(\s*deliveryToggling/);
    expect(s).toMatch(/setDeliveryToggling|deliveryToggling.*true/);
    expect(s).toMatch(/disabled.*deliveryToggling|deliveryToggling.*disabled/s);
  });
});
