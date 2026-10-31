import { describe, it, expect, afterAll } from 'vitest';
import { supabaseAdmin } from '@/lib/supabaseAdmin';
import bcrypt from 'bcryptjs';

// BUG-064 follow-up IB2 — the DB owns rider-location freshness.
// Requires the migration
//   supabase/migrations/20261012020000_rider_location_updated_at_db_clock.sql
// to be applied. Asserts that ANY current_location update stamps
// location_updated_at from the DB clock, including writers (like startOrderRide)
// that do not set the column themselves, and that db_now() is the reader clock.
describe('BUG-064 IB2 — DB clock owns rider location freshness', () => {
  const TAG = `ib2_${Date.now()}`;
  let riderId: string | null = null;

  it('stamps location_updated_at on a current_location update that omits it', async () => {
    const seededTs = new Date(Date.now() - 60_000).toISOString();

    const { data: rider, error: riderErr } = await supabaseAdmin
      .from('riders')
      .insert({
        name: `Rider_${TAG}`,
        phone: `997${TAG.slice(-7)}`,
        username: `r_${TAG}`,
        password_hash: await bcrypt.hash('secret123', 10),
        is_active: true,
        is_online: true,
        current_location: { lat: 24.1, lng: 85.1 },
        location_updated_at: seededTs,
      })
      .select('id')
      .single();
    expect(riderErr).toBeNull();
    riderId = rider!.id;

    // Wait so the DB clock clearly advances past the seeded timestamp.
    await new Promise((r) => setTimeout(r, 1100));

    // startOrderRide-shaped write: coordinates only, NO location_updated_at.
    const { error: updErr } = await supabaseAdmin
      .from('riders')
      .update({ current_location: { lat: 24.2, lng: 85.2 } })
      .eq('id', riderId);
    expect(updErr).toBeNull();

    const { data: after } = await supabaseAdmin
      .from('riders')
      .select('location_updated_at')
      .eq('id', riderId)
      .single();

    const afterMs = new Date(after!.location_updated_at).getTime();
    const seededMs = new Date(seededTs).getTime();
    expect(Number.isFinite(afterMs)).toBe(true);
    expect(afterMs).toBeGreaterThan(seededMs);
  });

  it('exposes db_now() as a valid DB-clock timestamp', async () => {
    const { data, error } = await supabaseAdmin.rpc('db_now');
    expect(error).toBeNull();
    expect(Number.isFinite(new Date(data as string).getTime())).toBe(true);
  });

  afterAll(async () => {
    if (riderId) {
      await supabaseAdmin.from('riders').delete().eq('id', riderId);
    }
  });
});
